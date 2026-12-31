import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { serveAccess } from './server/auth/node.ts';
import { serveAdministration } from './server/admin/node.ts';
import { serveSuppliers } from './server/suppliers/node.ts';
import { serveSupplierReports } from './server/supplier-reports/node.ts';
import { serveProfileTabs } from './server/profile-tabs/node.ts';
import { serveEnquiryPolicy } from './server/enquiries/node.ts';
import { serveWhatsAppDispatch } from './server/whatsapp-dispatch/node.ts';
import { serveCommercialEnquiries } from './server/commercial-enquiries/node.ts';
import { serveParser } from './server/parser/node.ts';
import { serveInbox } from './server/inbox/node.ts';
import { serveEmailSync } from './server/inbox-email/node.ts';
import { serveIntelligence } from './server/intelligence/node.ts';
import { serveOfficialTables } from './server/official-tables/node.ts';
import { serveAttachments } from './server/attachments/node.ts';
import { serveLocationKnowledge } from './server/location-knowledge/node.ts';
import { servePlatformBrief } from './server/platformBrief/node.ts';
// @ts-expect-error Build asset plugin intentionally runs as plain JavaScript.
import { pdfPreviewAssets } from './scripts/pdf-preview-assets.mjs';
export default defineConfig(({ mode }) => {
  // Load server-only ECO variables for the local API; none are injected into client code.
  const accessEnvironment = { ...process.env, ...loadEnv(mode, process.cwd(), 'ECO_'), ...loadEnv(mode, process.cwd(), 'OPENAI_') };
  return {
  // Keep static dependencies shared with batch review in the initial entry.
  // Dynamic views still load on demand without separate tiny shared requests.
  build: {
    modulePreload: { polyfill: false },
    rolldownOptions: {
      optimization: { inlineConst: true },
      output: { codeSplitting: { groups: [{ name: 'index', test: /\/src\/main\.tsx$/ }] } },
    },
  },
  plugins: [react(), pdfPreviewAssets(), {
    // Lucide 1.47 emits an unused property read after each static icon object.
    // Limit this optimisation to those literals. React relies on DOM reads for layout.
    name: 'eco-compact-lucide-icons',
    apply: 'build',
    transform: {
      filter: { id: /\/lucide-react\/dist\/esm\/icons\/[^/]+\.mjs$/ },
      handler(code) {
        return code.replace(/^(const __iconData = \{[^;]+\};)\n__iconData\.node;$/m, '$1');
      },
    },
  }, {
    name: 'eco-access-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/access/')) void serveAccess(req, res, accessEnvironment);
        else if (req.url?.split('?')[0] === '/api/enquiries/email-sync') void serveEmailSync(req, res, accessEnvironment);
        else if (req.url?.split('?')[0] === '/api/enquiries/inbox') void serveInbox(req, res, accessEnvironment);
        else if (req.url?.split('?')[0] === '/api/enquiries/dispatcher') void serveWhatsAppDispatch(req, res, accessEnvironment);
        else if (req.url?.split('?')[0] === '/api/enquiries/fixtures' || req.url?.split('?')[0] === '/api/enquiries/records') void serveCommercialEnquiries(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/enquiries/')) void serveEnquiryPolicy(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/parser/')) void serveParser(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/supplier-reports/')) void serveSupplierReports(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/profile-tabs/')) void serveProfileTabs(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/suppliers/')) void serveSuppliers(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/intelligence/')) void serveIntelligence(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/official-tables/')) void serveOfficialTables(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/attachments/')) void serveAttachments(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/location-knowledge/')) void serveLocationKnowledge(req, res, accessEnvironment);
        else if (req.url?.split('?')[0] === '/api/admin/platform-brief') void servePlatformBrief(req, res, accessEnvironment);
        else if (req.url?.startsWith('/api/admin/')) void serveAdministration(req, res, accessEnvironment);
        else next();
      });
    },
  }],
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173 },
  };
});
