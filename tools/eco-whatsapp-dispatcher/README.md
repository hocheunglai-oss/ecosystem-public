# ECO WhatsApp Dispatcher

Load this unpacked extension in the designated Chrome profile and keep its English WhatsApp Web session open. Use the **CONNECT DISPATCHER** action in **SETTINGS → PERSONAL DETAILS → SPEED BOARD FOR CHROME** on the live ECO site. Copy the connection code into the extension popup. The first successful connection enables the assigned pilot group for future Singapore confirmations. Your assigned group is shown in Personal Details. The code is a private 90-day dispatcher credential. It can be replaced using the same ECO action. Pause dispatch from the extension popup.

The ECO device reads its own purchasing-centre queue. It has no access to legacy SPC accounts or queues. It verifies a unique group, the exact group composer and the staged message before requesting a one-use server reservation. It sends one click and checks WhatsApp's outgoing acknowledgement. Existing drafts stay untouched. A missing tick triggers a check of the original message. Delivery records distinguish a WhatsApp acknowledgement from group members reading the message.

Version 1.0.2 compares complete outgoing messages so removing a grade cannot match part of an older amendment. It reports failure before staging separately. ECO retries that outcome once after five seconds before recording FAILED TO SEND. The owner can then retry individually or review failed batch items together against the unchanged route. If a send is uncertain, check the group before using RESEND. Reload the installed extension and its WhatsApp Web tab after updating.

Version 1.0.3 checks for the next delivery immediately after a confirmed send. A paired, polling device requests system wakefulness. Pausing, closing or navigating the tab releases that request, as does a 25-second gap in successful polls. Use a dedicated WhatsApp Web tab and keep the computer connected to power with its lid open. Administrators see an alert in ECO if the Singapore queue has had work waiting for more than a minute without progress.

Version 1.1.0 waits for slow group searches, the Send button and a tick. It stops on a changed search, duplicate group names, or a reply or edit in progress. It clicks Send at most once per reservation. On a lost response it retries only the final status, using the same claim. A pending report can resume after a worker restart within the same browser session. It contains the claim identifiers, outcome and expiry only. ECO still controls the lease and the single safe pre-send retry.

Version 1.2.0 requires a single WhatsApp Web tab in the paired profile. After 15 seconds without activity, a queued job can clear an unchanged chat search and close an identified header menu. No job means no cleanup. The tab can start on any chat. Typing during navigation interrupts the send. A dialog, reply, edit, media preview or ambiguous menu blocks new work. A pending status report can still reach ECO. Existing drafts are preserved. A matching draft goes to review. Dispatcher may remove its own exact staged text before a click if sending stops.

Keep one dedicated WhatsApp Web tab open. The alarms permission lets Chrome check for stalled polling every 30 seconds and prompt that tab to check again. The extension also checks on reconnect. A **!** on the toolbar means polling or a delivery needs attention. Open Dispatcher to check the status. **ONLINE** means the dedicated WhatsApp Web tab recently checked the ECO queue successfully. A tick confirms WhatsApp accepted the message. Check the group before acting on an uncertain result.

Version 1.2.1 reports Pause to ECO immediately. A lost connection is detected after 15 seconds without a ready poll, allowing an active delivery to finish. New work for a paused or offline dispatcher fails before sending. ECO automatically requests email and WhatsApp alerts for the administrator, grouped within five minutes. Resume the dispatcher and use RETRY on failed work. If a send is uncertain, check the group before retrying.

Version 1.2.2 checks a healthy idle queue every two seconds and backs off to five seconds on failure. A rejected connection code stops polling. Only one dispatcher can be paired for Singapore. To move it, choose **REPLACE DISPATCHER** in ECO and confirm **REPLACE CODE**. Copy the new code into the intended Chrome profile only. To resume the current dispatcher, use **RESUME** there.

Update the same folder while the queue is idle. Reload **ECO WhatsApp Dispatcher** in Chrome Extensions, then refresh the WhatsApp Web tab. Check version **1.5.0** and **ONLINE** in the existing profile. Keep the connection code private.

Version 1.3.0 uses the isolated WhatsApp Web content script to search, check the selected group and click Send once. Chrome's debugger permission is no longer needed. A worker reminder backs up the normal two-second poll. A fresh result from an active job keeps the queue online even after a slow search. The only automatic delivery retry remains a confirmed failure before staging.

Version 1.3.1 pastes multiline text through the WhatsApp editor. It checks each line before requesting permission and again before clicking Send. If WhatsApp joins lines or ignores the paste, check the draft before retrying.

Version 1.4.0 shows **ONLINE**, **OFFLINE**, **PAUSED** or **DISCONNECTED**. **PAUSE** keeps the pairing for **RESUME**. Confirm **DISCONNECT** to revoke the code in ECO and forget it on this computer. Group assignments and the WhatsApp login stay in place. Let queued work and pending receipts finish first. If the result is unconfirmed, the device pauses locally. Retry **DISCONNECT** when ECO is available. To reconnect after disconnection, use **CONNECT DISPATCHER** in ECO and enter the new code.

Version 1.4.1 allows identical enquiries and batches. **RESEND** sends another copy even if the earlier message has a tick. Only a new outgoing message with the full text and its own tick confirms this attempt. Existing drafts stay protected.

Version 1.4.2 keeps polling and sending through the English WhatsApp Web tip about voice and video calls. Dispatcher leaves the notice untouched. Modal prompts, other dialogs, call actions and drafts still stop sending.

Version 1.4.3 expands **Read more** once on a new outgoing batch when its preview matches. Only the complete message and its own WhatsApp tick confirm the send. A hidden or different ending still requires review.

Version 1.4.4 reports a screen it cannot use after four seconds of obstruction, allowing 15 seconds on startup. It leaves unknown dialogs alone. The notice worker contacts the configured ECO owner by email and WhatsApp. Its independent minute check also looks for 45 seconds of silence, excluding paused or busy devices. A healthy check re-arms alerts. Version 1.4.5 automatically replaces the private code on a healthy, idle Singapore connection after 60 days. The previous code stops working immediately. An interrupted update resumes with the same replacement. If the connection cannot renew, email reminders go out 14 days and one day before expiry. Expired, replaced or revoked codes require a fresh connection. WhatsApp controls its own linked-device session.

Version 1.4.6 recognises the WhatsApp tip about viewing recent calls with up to 32 people. It focuses the verified search field directly and leaves the tip alone. A covered group row or Send button still stops delivery.

Version 1.5.0 sends once and checks the original outgoing message. A late tick updates ECO, even after a restart when the original row ID and complete text can still be verified. The extension stores a receipt identifier and a digest in protected local storage. It never saves the message text. If the write to ECO fails, only the receipt is retried.

A missing group or a verified empty composer after a failed paste or unavailable Send button gets one shared retry after five seconds, before reservation only. Duplicate group names stop dispatch immediately. ECO queues an owner alert for a duplicate name or a receipt still missing after 60 seconds. The independent minute worker covers interrupted connections. Existing drafts, changed text and unreadable receipts require review. No automatic second click is permitted.

On an otherwise clear screen, Dispatcher can resume checking the queue five seconds after a click or scroll. Typing, searches and open menus still require 15 seconds of inactivity. The worker also reminds a delayed tab to check again after a delivery or interruption.

The extension connects only to live ECO and keeps the local credential in extension-only storage. An asleep device, closed tab or logged-out WhatsApp Web session delays dispatch. Compare held deliveries with WhatsApp before authorizing any manual send. Keep the legacy dispatcher in place through the pilot.
