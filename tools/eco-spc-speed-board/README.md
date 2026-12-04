# ECO SPC Speed Board

Run `node scripts/package-spc-speed-board.mjs <new-folder>` from the ECO checkout to include the shared ECO styles and fonts. Load the packaged directory as an unpacked extension in the supplier trader's designated Chrome profile. Sign in to ECO with an active SPC Trader or administrator account and leave the ECO tab open. Open WhatsApp Web in the same profile. The board docks alongside the chat workspace. The toolbar icon toggles it. The board uses the existing ECO tab's session. The enquiry dispatcher on the purchasing-centre machine continues delivering buyer-confirmed enquiries independently.

## SPC reference and ECO decisions

Reviewed the SPC board manifest, worker, content script, styles and tests at bunker-map revision `98a2c14120fdc42f92d5011c8423938e6bda4f5e` (manifest 0.7.1).

| SPC capability | ECO behavior |
| --- | --- |
| Shared enquiry feed, new markers, revision and outcome indicators | Role-checked Singapore feed with 50 recent records, trader, time, amendment, reoffer and outcome. The board refreshes while visible and validates revisions before copying. |
| Select rows, add an opening template, send to the current chat | Choose one or more records and copy the formatted message. The trader reviews the destination and sends in WhatsApp Web. |
| Hide a record or clear the current list | Hide or restore only on the signed-in ECO account in the current Chrome profile. |
| Supplier and buyer shortcuts, rename, reorder, remove | Save the open chat, rename its display label, and reorder by keyboard or drag with a visible insertion line. Open only an exact, uniquely visible chat. |
| Open sourcing groups, reply via a validated phone number, and drag enquiries to send | Pilot routing uses the trader's own saved chats. Direct buyer shortcuts depend on verified ECO contact routes and approval. |
| Delivery incidents and version notifications | Delivery status on the affected enquiry and an update notice if the feed contract changes. |
| Unread badges, supplier duplicate comparisons and Brent ticker | Retain these in legacy SPC pending verified ECO data sources and pilot feedback. |

The board uses the original SPC layout inside WhatsApp Web. Supplier and buyer shortcuts sit on the left and enquiries on the right. On a wide screen the board is 720 px across its two columns. Click an enquiry row to select it. The shortcut menu opens a verified chat and can copy selected enquiries for the trader to review and send. The board stores its shortcuts, opening template and hidden IDs per ECO account. It clears the displayed feed when the session is signed out, inactive, in VIEW AS or lacks the required role.

After loading or reloading the unpacked extension, refresh WhatsApp Web and use OPEN ECO on the board to open a fresh ECO tab in the same profile. Chrome may not inject the connection into an ECO tab that was already open.
