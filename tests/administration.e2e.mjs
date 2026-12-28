import { auditDescription } from '../server/admin/auditDescription.ts';
import { installEmptyLiveInbox } from './fixtures/empty-live-inbox.mjs';
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit, expect } from "@playwright/test";
import { installStagingCookies } from "./fixtures/protection-cookies.mjs";

const base = process.env.ECO_ADMIN_UI_ORIGIN || "http://127.0.0.1:4286";
const out = resolve(
  process.env.ECO_ADMIN_UI_OUTPUT || "output/administration-ui",
);
await mkdir(out, { recursive: true });
const reports = [];
const user = {
  id: "10000000-0000-4000-8000-000000000001",
  email: "owner@example.test",
  displayName: "SAMPLE TRADER",
  phone: "+6591815902",
  officeId: "HONG KONG",
  officeName: "HONG KONG",
  isAdmin: true,
  isSpcTrader: false,
  isManager: false,
  isActive: true,
  activated: true,
  passwordChangeSuggested: false,
  revision: 1,
};
const now = "2026-10-14T10:00:00Z";
const item = {
  id: "20000000-0000-4000-8000-000000000001",
  title: "Delivery window needs clarification",
  description:
    "Please include the delivery time window in the Singapore port information.",
  category: "data",
  status: "new",
  priority: "normal",
  pagePath: "/ports",
  submitterId: user.id,
  submitterName: user.displayName,
  officeName: user.officeName,
  assigneeId: null,
  assigneeName: null,
  resolution: "",
  createdAt: now,
  updatedAt: now,
  revision: 1,
};
const health = {
  schemaVersion: 1,
  status: "unknown",
  observedAt: now,
  expiresAt: "2026-10-14T10:02:00Z",
  cacheTtlSeconds: 120,
  checks: [
    {
      id: "database",
      label: "Database connectivity",
      status: "healthy",
      detail: "Authenticated database probe completed.",
      checkedAt: now,
      latencyMs: 36,
    },
    {
      id: "backup",
      label: "Database backup",
      status: "unknown",
      detail: "No verified backup evidence is connected.",
      checkedAt: null,
    },
    {
      id: "restore",
      label: "Recovery test",
      status: "unknown",
      detail: "No verified restore test is recorded.",
      checkedAt: null,
    },
  ],
};
function emailHealth(status = 'unknown') {
  return { id: 'email-intake', label: 'EMAIL INTAKE', status, checkedAt: status === 'unknown' ? null : now,
    detail: status === 'unknown' ? 'EMAIL INTAKE HAS NOT BEEN VERIFIED.' : status === 'healthy' ? 'VERIFIED RECEIVER CHECKPOINT IS CURRENT.' : 'EMAIL RECEIVING REQUIRES ATTENTION.',
    metrics: { configured_sources: status === 'unknown' ? 0 : 1, enabled_sources: status === 'unknown' ? 0 : 1, enabled_email_sources: status === 'unknown' ? 0 : 1,
      last_checkpoint: status === 'unknown' ? null : status === 'healthy' ? now : '2026-10-14T09:00:00Z', quarantined: 0, failed_sources: 0, stale_leases: status === 'degraded' ? 1 : 0 } };
}
const info = {
  schemaVersion: 1,
  application: { name: "ECO", version: "0.1.0" },
  build: {
    builtAt: now,
    releaseId: "eco-20261014-a13fe59",
    sourceSha256: "a".repeat(64),
    sourceFileCount: 85,
    lockfileSha256: "b".repeat(64),
    gitCommit: null,
    gitWorktree: "dirty",
  },
  dependencies: [
    { name: "react", version: "19.3.0", scope: "runtime" },
    { name: "@supabase/supabase-js", version: "2.117.3", scope: "runtime" },
    { name: "typescript", version: "7.0.2", scope: "development" },
  ],
  migrations: {
    bundledHead: "20261014100000_eco_administration",
    count: 5,
    sha256: "c".repeat(64),
  },
  targets: {
    databaseRegion: "ap-southeast-1",
    databaseProjectRef: "test-project",
    computeRegions: ["sin1"],
    identityMode: "independent-password",
  },
  runtime: {
    node: "24.10.0",
    requiredNode: "24.x",
    environment: "preview",
    deploymentId: "dpl_ui_fixture",
    region: "sin1",
  },
};

async function mock(context, options = {}) {
  const state = {
    user: options.user ?? user,
    items: [{ ...item }],
    requests: [],
    parserRequests: [],
    emailHealth: "unknown",
    mode: "data",
  };
  await installEmptyLiveInbox(context);
  await context.route("**/api/enquiries/dispatcher", route => route.fulfill({
    json: { routes: [{ centre: "singapore", groupName: "Synthetic Group", canConnect: true, connected: true }] },
  }));
  await context.route("**/api/access/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      "/api/access/",
      "",
    );
    if (options.signedOut)
      return route.fulfill({
        status: 401,
        json: { message: "Sign in required." },
      });
    if (path === "session")
      return route.fulfill({
        json: {
          user: state.user,
        },
      });
    if (path === "users/reset-password") {
      const {id,requestId} = route.request().postDataJSON();
      if (!state.resetRejected) {
        state.resetRejected = true;
        return route.fulfill({status:400,json:{message:'Check administrator password.',operationState:'failed'}});
      }
      if (!state.retryReset) {
        state.retryReset = requestId;
        return route.fulfill({status:503,json:{message:'Request pending.',operationState:'pending'}});
      }
      assert.equal(requestId,state.retryReset);
      return route.fulfill({json:{user:{...user,id,displayName:'A FORMER USER',email:'former@example.test',isActive:false,isAdmin:false,revision:2}}});
    }
    if (path === "users")
      return route.fulfill({
        json: {
          users: [{ ...user, id: "10000000-0000-4000-8000-000000000002", displayName: "A FORMER USER", email: "former@example.test", isAdmin: false, isActive: false }, user],
          offices: [{ id: "HONG KONG", name: "HONG KONG" }],
        },
      });
    if (path === "profile-requests") {
      state.profile = route.request().postDataJSON();
      return route.fulfill({ json: {request: { id:state.profile.requestId, field:state.profile.field,
        userId:user.id, status:'pending', currentValue:user.email, requestedValue:state.profile.value, requestedAt:now }} });
    }
    if (path === "phone-requests")
      return route.fulfill({ json: { requests: [], offices:['HONG KONG','SINGAPORE'] } });
    return route.fulfill({
      status: 403,
      json: { message: "Unexpected access request" },
    });
  });
  // Administration uses LIVE data; Parser Reports uses its own
  // authenticated parser-report list, even when that list is empty.
  await context.route("**/api/enquiries/test-policy", (route) =>
    route.fulfill({ json: { enabled: false, generation: "" } }),
  );
  await context.route("**/api/parser/reports?*", (route) => {
    const request = route.request(), url = new URL(request.url());
    assert.equal(request.method(), "GET");
    assert.equal(url.searchParams.get("dataMode"), "live");
    assert.equal(url.searchParams.has("generation"), false);
    state.parserRequests.push(url.searchParams.toString());
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await context.route("**/api/admin/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.replace("/api/admin/", ""),
      method = route.request().method();
    state.requests.push({ path, method, query: url.searchParams.toString() });
    const reply = (json, status = 200) => route.fulfill({ json, status });
    if (path === "feedback/contributions")
      return reply({
        count: 0,
        items: [],
        periodStart: now,
        periodEnd: now,
        timeZone: "Asia/Hong_Kong",
        source: "shared-feedback",
      });
    if (state.mode === "error")
      return reply({ message: "Service temporarily unavailable." }, 503);
    if (path === "feedback" && method === "POST") {
      const body = route.request().postDataJSON();
      assert.match(body.requestId, /^[a-f0-9-]{36}$/);
      assert.ok(!body.submitterId);
      const created = {
        ...item,
        ...body,
        description: body.description,
        id: body.requestId,
      };
      state.items.unshift(created);
      return reply({ item: created });
    }
    if (path === "feedback/delete") {
      const body = route.request().postDataJSON();
      const current = state.items.find(x => x.id === body.id);
      assert.equal(body.expectedRevision, current.revision);
      state.items = state.items.filter(x => x.id !== body.id);
      return reply({ id: body.id });
    }
    if (path === "feedback/triage") {
      const body = route.request().postDataJSON();
      assert.equal(
        body.expectedRevision,
        state.items.find((x) => x.id === body.id).revision,
      );
      assert.deepEqual(Object.keys(body).sort(), ["expectedRevision","id","requestId","resolution","status"]);
      const updated = {
        ...state.items.find((x) => x.id === body.id),
        ...body,
        revision: body.expectedRevision + 1,
      };
      state.items = state.items.map((x) => (x.id === body.id ? updated : x));
      return reply({ item: updated });
    }
    if (path === "feedback") {
      let items = state.mode === "empty" ? [] : state.items;
      if (url.searchParams.get("status"))
        items = items.filter(
          (x) => x.status === url.searchParams.get("status"),
        );
      if (url.searchParams.get("search"))
        items = items.filter((x) =>
          x.title
            .toLowerCase()
            .includes(url.searchParams.get("search").toLowerCase()),
        );
      if (url.searchParams.has("cursor")) {
        assert.equal(url.searchParams.get("cursor"), "fixture-page-2");
        return reply({
          items: [{ ...item, id: "20000000-0000-4000-8000-000000000002", title: "Earlier feedback" }],
          nextCursor: null,
        });
      }
      return reply({ items, nextCursor: "fixture-page-2" });
    }
    if (path === "audit")
      return reply({
        items:
          state.mode === "empty"
            ? []
            : [
                {
                  id: "30000000-0000-4000-8000-000000000001",
                  occurredAt: now,
                  actorId: user.id,
                  actorName: user.displayName,
                  action: "feedback.triaged",
                  targetName: item.title,
                  targetId: item.id,
                  source: "administration",
                  details: {
                    before: { status: "new" },
                    previousStatus: "in-progress", status: "resolved",
                  },
                },
                {
                  id: "access:709",
                  occurredAt: now,
                  actorId: user.id,
                  actorName: user.displayName,
                  action: "dismiss-password-prompt",
                  targetId: user.id,
                  targetName: user.displayName,
                  source: "access",
                  details: {},
                },
              ].map(event => ({ ...event, description: auditDescription(event) })),
        nextCursor: null,
      });
    if (path === "system-health") return reply({ ...health, checks: [...health.checks, emailHealth(state.emailHealth)] });
    if (path === "system-information") return reply(info);
    return reply({ message: "Unexpected request" }, 404);
  });
  return state;
}

async function selectRecord(record) {
  const paint = () => record.evaluate(node => {
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, shadow: style.boxShadow,
      geometry: [style.padding, style.fontSize, style.lineHeight,
        style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth] };
  });
  await expect(record).toHaveAttribute("aria-pressed", "false");
  const before = await paint();
  await record.click();
  await expect(record).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await paint()).background).not.toBe(before.background);
  const selected = await paint();
  assert.match(selected.shadow, /inset/, "Selected administration record has a visible selection marker");
  assert.deepEqual(selected.geometry, before.geometry, "Selection paint keeps record typography, padding and border widths");
}

for (const [engine, type] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  if (process.env.ECO_TEST_ENGINE && process.env.ECO_TEST_ENGINE !== engine)
    continue;
  const browser = await type.launch({ headless: true });
  try {
    for (const width of [1440, 320, 390])
      for (const theme of ["light", "dark"]) {
        if (process.env.ECO_TEST_WIDTH && +process.env.ECO_TEST_WIDTH !== width)
          continue;
        if (process.env.ECO_TEST_THEME && process.env.ECO_TEST_THEME !== theme)
          continue;
        const context = await browser.newContext({
          viewport: { width, height: 1000 },
          isMobile: width < 760,
          hasTouch: width < 760,
          reducedMotion: "reduce",
        });
        await installStagingCookies(context, base);
        const state = await mock(context);
        await context.addInitScript(
          (theme) => localStorage.setItem("ecosystem.theme.v1", theme),
          theme,
        );
        const page = await context.newPage(),
          errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.clock.setFixedTime(new Date(now));
        const shot = async (name) => {
          await page.screenshot({
            path: `${out}/${engine}-${width}-${theme}-${name}.png`,
            fullPage: true,
          });
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
            `${name}: horizontal overflow`,
          );
          for (const box of await page
            .locator(
              ".admin-content,.admin-detail,.admin-panel,.admin-feedback-form",
            )
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const r = node.getBoundingClientRect();
                return { x: r.x, right: r.right };
              }),
            ))
            assert.ok(
              box.x >= -1 && box.right <= width + 1,
              `${name}: clipped panel`,
            );
          if (width < 760)
            for (const box of await page
              .locator(
                ".admin-navigation button,.admin-content .ui-button,.admin-feedback-form .ui-button,.eco-administration input,.eco-administration select,.eco-feedback-portal input,.eco-feedback-portal select",
              )
              .evaluateAll((nodes) =>
                nodes
                  .map((node) => node.getBoundingClientRect().height)
                  .filter((height) => height > 0),
              ))
              assert.ok(box >= 43, `${name}: phone touch target`);
        };
        try {
          await page.goto(base);
          await page
            .getByRole("main", { name: "ECOSYSTEM workspace" })
            .waitFor();
          await page
            .getByRole("button", { name: "Settings", exact: true })
            .click();
          const settings = page.getByRole("navigation", { name: "Settings", exact: true });
          await expect(page.locator(".personal-settings")).toContainText("Synthetic Group");
          await expect(page.getByRole("button", { name: /connect dispatcher/i })).toHaveCount(0);
          const cards = await page.locator(".personal-settings > section").evaluateAll(elements => elements.map(el => {
            const { y, height } = el.getBoundingClientRect();
            return { y, height };
          }));
          if (width > 760) assert.ok(Math.abs(cards[0].height - cards[1].height) < 1, "Personal settings cards align");
          else assert.ok(cards[1].y >= cards[0].y + cards[0].height, "Personal settings cards stack");
          const preferences = page.getByRole("region", { name: "Preferences", exact: true });
          await expect(preferences.getByLabel("Background")).toBeVisible();
          await expect(page.getByText("SPC WhatsApp group", { exact: true })).toBeVisible();
          const zone = preferences.getByLabel("Time zone");
          await expect(zone.locator("option:checked")).toHaveText(/Office · Hong Kong/i);
          assert.ok((await zone.locator("option").count()) <= 14);
          await shot("personal-details");
          await zone.selectOption("America/New_York");
          await preferences.scrollIntoViewIfNeeded();
          await shot("preferences");
          await page.getByRole("button", { name: "Request change", exact: true }).click();
          const field = page.getByRole("combobox", { name: "Request change", exact: true });
          for (const label of ["Name", "Office", "Email", "SPC WhatsApp group"]) {
            await field.selectOption({ label });
            await expect(page.getByLabel("New " + label, { exact: true })).toBeVisible();
          }
          await field.selectOption({ label: "Email" });
          await page.getByLabel("New Email", { exact: true }).fill("CaseSensitive@example.test");
          await page.locator(".personal-phone-form").scrollIntoViewIfNeeded();
          await shot("request-change");
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          const users = settings.getByRole("button", { name: "User Management", exact: true });
          assert.equal(await users.evaluate(button => button.nextElementSibling.textContent), "Feedback");
          await users.click();
          const directory = page.locator(".users-access-list");
          await expect(directory.getByRole("button").first()).toContainText(user.displayName);
          await expect(directory.getByRole("button").last()).toContainText("A FORMER USER");
          await expect(directory.getByRole("separator", { name: "Inactive users" })).toBeVisible();
          await expect(page.locator(".users-access-offices button span:last-child")).toHaveText("1");
          await directory.getByRole("button").first().click();
          const editor = page.locator(".users-access-editor");
          const saveUser = editor.getByRole("button", { name: "Save changes", exact: true });
          await expect(saveUser).toBeDisabled();
          await editor.getByLabel("WhatsApp phone").fill("+65 9181-5902");
          await expect(editor.getByLabel("WhatsApp phone")).toHaveValue("+6591815902");
          await editor.getByLabel("Name", {exact:true}).fill(user.displayName + " ");
          await expect(saveUser).toBeDisabled();
          await editor.getByLabel("Name", {exact:true}).fill("NEW NAME");
          await expect(saveUser).toBeEnabled();
          await editor.getByLabel("Name", {exact:true}).fill(user.displayName);
          await expect(saveUser).toBeDisabled();
          await saveUser.scrollIntoViewIfNeeded();
          await shot("unchanged-user");
          await editor.getByRole("button", {name:"Close",exact:true}).click();
          await page.getByRole("searchbox", { name: "Search users" }).fill("former");
          await expect(directory.getByRole("button")).toHaveCount(1);
          await expect(directory.getByRole("button")).toContainText("A FORMER USER");
          await expect(directory.getByRole("separator")).toHaveCount(0);
          await page.getByRole("searchbox", { name: "Search users" }).clear();
          await shot("inactive-users");
          await directory.getByRole("button").last().click();
          await editor.getByRole("button",{name:"Reset password",exact:true}).click();
          const reset = editor.getByRole('form',{name:'Reset password'});
          const sample = 'Example' + Date.now();
          await reset.getByLabel('New password').fill(sample);
          await reset.getByLabel('Confirm password').fill(sample);
          await reset.getByLabel('Your administrator password').fill(sample);
          await reset.getByRole('button',{name:'Reset password'}).click();
          await expect(reset.getByRole('alert')).toContainText('Password reset failed.');
          await expect(reset.getByRole('alert')).toBeInViewport();
          await shot('reset-failure');
          await reset.getByRole('button',{name:'Reset password'}).click();
          await expect(reset).toContainText('Password reset not confirmed');
          await reset.getByRole('button',{name:'Retry request'}).click();
          await expect(editor.getByRole('status')).toHaveText('Password reset successful.');
          await expect(editor.getByRole('status')).toBeInViewport();
          await expect(editor.locator('input[type=password]')).toHaveCount(0);
          await shot('reset-success');
          await editor.getByRole('button',{name:'Close',exact:true}).click();
          await settings.getByRole("button", { name: "Feedback", exact: true }).click();
          await expect(page.getByRole("heading", { name: "Feedback", exact: true })).toBeVisible();
          await expect(
            page.getByRole("button", {
              name: /Delivery window needs clarification/,
            }),
          ).toBeVisible();
          await shot("feedback");
          await selectRecord(page
            .getByRole("button", {
              name: /Delivery window needs clarification/,
            }));
          const detail = page.getByRole("complementary", {
            name: "Feedback details",
          });
          await expect(detail).toBeVisible();
          await expect(detail.getByLabel("Assigned to")).toHaveCount(0);
          await expect(detail.getByLabel("Priority")).toHaveCount(0);
          await expect(page.getByText(/normal priority|unassigned/i)).toHaveCount(0);
          await expect(detail.locator("select option")).toHaveText([/new/i,/in progress/i,/^resolved$/i]);
          await expect(page.getByLabel("Feedback status").locator("option[value=closed]")).toHaveCount(0);
          const saveFeedback = detail.getByRole("button", { name: "Save changes", exact: true });
          await expect(saveFeedback).toBeDisabled();
          await detail
            .getByLabel("Status", { exact: true })
            .selectOption("resolved");
          await expect(saveFeedback).toBeDisabled();
          await detail
            .getByLabel("Resolution", { exact: true })
            .fill("Port delivery guidance updated and checked.");
          await expect(saveFeedback).toBeEnabled();
          await shot("feedback-detail");
          await detail
            .getByRole("button", { name: "Save changes", exact: true })
            .click();
          await expect(page.locator(".admin-notice[role=status]")).toContainText(
            /Feedback updated/i,
          );
          await page
            .getByLabel("Search Feedback", { exact: true })
            .fill("unknown feedback");
          await expect(
            page.getByText("No matching feedback", { exact: true }),
          ).toBeVisible();
          await page
            .locator(".admin-toolbar")
            .getByRole("button", { name: "Clear", exact: true })
            .click();
          await expect(
            page.getByRole("button", {
              name: /Delivery window needs clarification/,
            }),
          ).toBeVisible();
          await page.getByRole("button", { name: "Next", exact: true }).click();
          await expect(page.getByText(/Page 2 ·/)).toBeVisible();
          await expect(page.getByRole("button", { name: /Earlier feedback/ })).toBeVisible();
          // A cleared search must not leave a debounce timer that silently resets
          // pagination. Deliberately cross that timer boundary before returning.
          await page.waitForTimeout(350);
          await expect(page.getByText(/Page 2 ·/)).toBeVisible();
          await expect(page.getByRole("button", { name: "Previous", exact: true })).toBeEnabled();
          await page
            .getByRole("button", { name: "Previous", exact: true })
            .click();
          await expect(page.getByText(/Page 1 ·/)).toBeVisible();
          await selectRecord(page.getByRole("button", { name: /Delivery window needs clarification/ }));
          await detail.getByRole("button", { name: "Delete", exact: true }).click();
          await detail.getByRole("button", { name: "Cancel", exact: true }).click();
          assert.equal(state.items.length, 1);
          assert.equal(state.requests.filter(x => x.path === "feedback/triage").length, 1);
          await detail.getByRole("button", { name: "Delete", exact: true }).click();
          await shot("delete-confirm");
          await detail.getByRole("button", { name: "Delete feedback", exact: true }).click();
          await expect(page.getByText("Feedback deleted.", { exact: true })).toBeVisible();
          await expect(page.getByText("No matching feedback", { exact: true })).toBeVisible();
          assert.equal(state.items.length, 0);
          await settings.getByRole("button", { name: "Personal details", exact: true }).click();
          await expect(zone).toHaveValue("America/New_York");
          await page.getByRole("button", { name: "Request change", exact: true }).click();
          await field.selectOption({ label: "Email" });
          await page.getByLabel("New Email", { exact: true }).fill("CaseSensitive@example.test");
          await page.getByRole("button", { name: "Submit request", exact: true }).click();
          await expect(page.getByRole("status").filter({ hasText: "Change requested." })).toBeVisible();
          assert.equal(state.profile.value, "CaseSensitive@example.test");
          assert.equal(state.profile.field, "Email");
          assert.equal(state.items.length, 0);
          await expect(page.locator(".personal-identity")).toContainText(user.email);
          const nav = settings;
          await expect(nav.getByRole("button", { name: "Administration", exact: true })).toHaveCount(0);
          await nav.getByRole("button", { name: "Audit Log", exact: true }).click();
          await expect(nav.getByRole("button", { name: "Audit Log", exact: true })).toHaveAttribute("aria-current", "page");
          await selectRecord(page.getByRole("button", { name: /sample trader reviewed feedback/i }));
          const auditDetails = page.getByLabel("Audit event details");
          await expect(auditDetails).toContainText(item.title);
          await shot("audit");
          await expect(page.locator(".admin-facts").first()).toContainText(/resolved/i);
          const skip = /sample trader skipped the password change reminder/i;
          await selectRecord(page.getByRole("button", { name: skip }));
          await expect(auditDetails.getByRole("heading", { name: skip })).toBeVisible();
          await expect(auditDetails.getByText(user.displayName, { exact: true })).toHaveCount(0);
          await auditDetails.getByText("Reference", { exact: true }).click();
          await expect(auditDetails.getByText("access:709", { exact: true })).toBeVisible();
          await expect(auditDetails.getByText(user.id, { exact: true })).toBeVisible();
          await auditDetails.scrollIntoViewIfNeeded();
          await shot("audit-skip");
          await expect(nav.getByRole("button", { name: /Import Activity|Deleted Fixtures/ })).toHaveCount(0);
          assert.equal(state.requests.some(request => request.path.startsWith("imports")), false);
          assert.equal(state.parserRequests.length, 0);
          await nav
            .getByRole("button", { name: "System Health", exact: true })
            .click();
          await expect(
            page.getByText("No verified backup evidence is connected."),
          ).toBeVisible();
          await shot("health");
          const email = page.locator('.admin-panel').filter({ has: page.getByRole('heading', { name: 'EMAIL INTAKE', exact: true }) });
          await expect(email.locator('.admin-status')).toHaveText('unknown');
          for (const status of ['unknown', 'degraded', 'healthy']) {
            if (status !== 'unknown') { state.emailHealth = status; await page.getByRole('button', { name: 'Refresh', exact: true }).click(); }
            await expect(email.locator('.admin-status')).toHaveText(status);
            await email.scrollIntoViewIfNeeded(); await shot(`email-health-${status}`);
            const textGaps = await email.locator('.admin-facts').evaluate(list => [...list.querySelectorAll('dt')].map(label => {
              const labelRange = document.createRange(), valueRange = document.createRange();
              labelRange.selectNodeContents(label); valueRange.selectNodeContents(label.nextElementSibling);
              const labelRight = Math.max(...[...labelRange.getClientRects()].map(rect => rect.right));
              const valueLeft = Math.min(...[...valueRange.getClientRects()].map(rect => rect.left));
              return { label: label.textContent, gap: valueLeft - labelRight };
            }));
            assert.ok(textGaps.every(({ gap }) => gap >= 1), `Email intake ${status} labels do not overlap values: ${JSON.stringify(textGaps)}`);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Email intake ${status} does not overflow`);
          }
          await nav
            .getByRole("button", { name: "System Information", exact: true })
            .click();
          await expect(page.getByText("19.3.0", { exact: true })).toBeVisible();
          await page.getByText("Build verification", { exact: true }).click();
          await shot("system");
          state.mode = "error";
          await page
            .getByRole("button", { name: "Refresh", exact: true })
            .click();
          await expect(page.getByRole("alert")).toContainText(
            "Service temporarily unavailable",
          );
          await expect(page.getByText("19.3.0", { exact: true })).toHaveCount(
            0,
          );
          await shot("error");
          state.mode = "empty";
          await nav
            .getByRole("button", { name: "Audit Log", exact: true })
            .click();
          await expect(
            page.getByText("No matching audit events", { exact: true }),
          ).toBeVisible();
          await shot("empty");
          state.mode = "data";
          await page
            .getByRole("button", { name: "Close workspace", exact: true })
            .click();
          await page
            .getByRole("button", {
              name: "Feedback for ecosystem",
              exact: true,
            })
            .click();
          // The portal preserves an unsent draft while users check their shared status.
          const composer = page.getByRole("form", {
            name: "Submit feedback",
            exact: true,
          });
          await expect(composer).toBeVisible();
          await composer
            .getByLabel("Title", { exact: true })
            .fill("A");
          await composer
            .getByLabel("Details", { exact: true })
            .fill("B");
          await composer
            .getByLabel("Page (optional)", { exact: true })
            .selectOption("enquiry");
          const feedbackTabs = page.locator(".eco-feedback-portal > .tabs");
          await expect(feedbackTabs).toHaveCSS("column-gap", "5px");
          await expect(feedbackTabs).toHaveCSS("padding-bottom", "9px");
          await expect(feedbackTabs.locator("button.active")).toHaveCSS("border-radius", "8px");
          await expect(feedbackTabs.locator("button.active")).not.toHaveCSS("box-shadow", "none");
          await feedbackTabs
            .getByRole("button", { name: "My feedback", exact: true })
            .click();
          await expect(
            page.getByRole("region", { name: "My feedback", exact: true }),
          ).toContainText("No feedback yet");
          await expect(page.getByRole("region", { name: "My feedback", exact: true })).not.toContainText("Delivery window needs clarification");
          await feedbackTabs
            .getByRole("button", { name: "Submit feedback", exact: true })
            .click();
          await expect(
            composer.getByLabel("Title", { exact: true }),
          ).toHaveValue("A");
          await shot("submit");
          await composer
            .getByRole("button", { name: "Submit feedback", exact: true })
            .click();
          await expect.poll(() => state.items.length).toBe(1);
          await expect(page.locator(".feedback-receipt[role=status]")).toContainText("Feedback submitted.");
          await expect(page.locator(".feedback-receipt[role=status]")).toContainText("A");
          await expect(feedbackTabs.getByRole("button", { name: "My feedback", exact: true })).toHaveAttribute("aria-pressed", "true");
          await expect(composer).toBeHidden();
          await expect(page.getByRole("region", { name: "My feedback", exact: true }).getByText("A", { exact: true })).toBeVisible();
          await shot("my-feedback");
          await feedbackTabs.getByRole("button", { name: "Submit feedback", exact: true }).click();
          await expect(composer.getByLabel("Title", { exact: true })).toHaveValue("");
          await expect(page.locator(".feedback-receipt")).toHaveCount(0);
          assert.ok(
            state.requests.some(
              (request) =>
                request.path === "feedback" &&
                request.query.includes("scope=mine"),
            ),
          );
          assert.equal(state.items[0].pagePath, "/enquiry");
          assert.equal(state.items[0].description, "B");
          assert.equal(
            state.requests.filter(
              (x) => x.method === "POST" && x.path === "feedback",
            ).length,
            1,
          );
          assert.deepEqual(errors, []);
          reports.push({ engine, width, theme, passed: true });
          console.log(`PASS ${engine} ${width} ${theme}`);
        } catch (error) {
          await shot("failure").catch(() => {});
          await writeFile(
            `${out}/${engine}-${width}-${theme}-failure.html`,
            await page.content(),
          );
          console.log("PAGE ERRORS", errors);
          throw error;
        } finally {
          await context.close();
        }
      }
    if (!process.env.ECO_TEST_WIDTH)
      for (const role of ["trader", "signed-out"]) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
        await installStagingCookies(context, base);
        const state = await mock(
          context,
          role === "trader"
            ? { user: { ...user, isAdmin: false } }
              : { signedOut: true },
        );
        const page = await context.newPage();
        try {
          await page.goto(base);
          if (role === "signed-out") {
            await expect(
              page.getByLabel("Email", { exact: true }),
            ).toBeVisible();
            await expect(
              page.getByRole("button", { name: /Audit Log|Administration|System Health|System Information/i }),
            ).toHaveCount(0);
          } else {
            await page
              .getByRole("button", { name: "Settings", exact: true })
              .click();
            await expect(
              page.getByRole("button", { name: /Audit Log|Administration|System Health|System Information/i }),
            ).toHaveCount(0);
            await page
              .getByRole("button", { name: "Close workspace", exact: true })
              .click();
            await page
              .getByRole("button", {
                name: "Feedback for ecosystem",
                exact: true,
              })
              .click();
            const composer = page.getByRole("form", {
              name: "Submit feedback",
            });
            await expect(composer).toBeVisible();
            await page
              .locator(".eco-feedback-portal > .tabs")
              .getByRole("button", { name: "My feedback", exact: true })
              .click();
            await expect(
              page.getByRole("region", { name: "My feedback", exact: true }),
            ).toContainText("Delivery window needs clarification");
            assert.ok(
              state.requests.some(
                (request) =>
                  request.path === "feedback" &&
                  request.query.includes("scope=mine"),
              ),
            );
          }
          assert.ok(
            !state.requests.some((x) =>
              ["audit", "system-health", "system-information"].includes(x.path),
            ),
          );
          assert.deepEqual(state.parserRequests, []);
          reports.push({ engine, role, passed: true });
          console.log(`PASS ${engine} ${role}`);
        } finally {
          await context.close();
        }
      }
  } finally {
    await browser.close();
  }
}
await writeFile(`${out}/results.json`, JSON.stringify(reports, null, 2));
