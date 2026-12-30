# crft Play

Rooms, till and management for **PlayStation lounges**: timed rooms, packages and reservations, drinks and snacks, stock, shifts, staff and reports. Windows desktop app (Electron + built-in SQLite, nothing else to install). English and Arabic.

## Start
- Run the crft Play Windows installer, or `npm start` for development.
- On a fresh install, select **Owner** and enter **1234**, then use **Change my password**. New staff accounts use the password entered when they are created.
- Set up in this order: Settings → **General** (name, language, currency), Settings → **Rooms & time** (rooms, price per hour, packages), **Menu** (drinks and snacks), **Staff**.
- **Try it with demo data:** double-click `Start demo.bat`. It opens a DEMO Lounge with two months of made-up business, in its own folder, so your own data is never touched. Every account's password is **1234**. `npm run demo` makes it again, up to today (close the demo first).
- Forgot the owner password? Select the owner on the lounge PC, click **Forgot owner password?** and enter the linked crft account and a new password. It needs internet. Without a linked account, contact crft.

## How a room works
- **A room is a table with a kind, a price per hour and a clock.** Drinks are ordinary orders on that room.
- Start it with **open time**, a **set time** (the till sounds when it is up) or a **package** (fixed price, extra time at the hour price). It can be paused, given more time, moved to another room (time so far keeps its price), or stopped onto another room's bill.
- **The customer:** starting a room asks for a name and phone and saves them. Typing part of a name or number shows saved customers to pick from. **Start without details** is for people who don't want to give theirs; nothing is saved.
- **Stopping the clock puts the playtime on the bill as an order.** From there paying, splitting, tabs, refunds, receipts, shifts and reports are the same as for any order.
- Settings → **Rooms & time**: rooms, packages, rounding, least time charged, free minutes, the sound and online booking.

## 🎮 The PlayStations go on and off by themselves (Settings → PlayStation control)
Off by default. It is for PS4 and PS5 on the same network as the lounge PC, by cable or Wi-Fi. Turn it on, then press **Link** next to each PS4 or PS5 room, once: sign in with the account on that PlayStation, choose it from the ones found on the network, and type the 8 numbers it shows (the window says where to find them on a PS4 and on a PS5). Any number of PlayStations.

- **Starting** a room turns its PlayStation on. **Pausing** or **stopping** turns it off (rest mode). Moving a room turns the old one off and the new one on.
- With a set time or a package, the till warns 5 minutes before the end. When the time is up the PlayStation goes off by itself; adding time turns it back on.
- A PlayStation that is on in a room with no clock is turned off, and the till says so.
- One that doesn't answer never holds up the clock or the bill: the till shows which one, with a button to try again.
- Each PlayStation needs *Remote Play* and, in its rest mode settings, **Stay Connected to the Internet** and **Enable Turning On from Network**; the link window lists them. A network cable is safer than Wi-Fi.
- **No internet?** It is needed only once, to link each PlayStation. After that the lounge PC talks to it over the lounge's own network. A lounge with no internet at all can connect the PC and the PlayStation to a phone's hotspot, link them there, and put both back: crft Play finds the PlayStation again by itself.

## Screens
| Screen | What it does |
|---|---|
| Rooms | Every room with its clock, bill and customer. Start, pause, add time, order drinks, move, stop and pay |
| Reservations | Bookings by day, and booking requests sent from phones |
| Quick sale | Drinks and snacks for someone who is not in a room, or added to a room's bill. Discounts, notes, split bills, **↩ Return / Remake** |
| Dashboard | For the owner: the rooms playing now, income, playtime for each room, busy hours, next bookings, what needs attention |
| Attendance | Clock in and out. Late rules and overtime are under **Staff → Attendance → Clock-in rules** |
| Shift | The drawer: opening cash, cash in and out, ending the shift and its report |
| Sales | Every order, filtered by Room or Quick sale, payment method and dates. Cashiers see only the open shift |
| Tabs | Take now, pay later. Staff have a tab automatically; pay it in full, by item or by amount |
| Menu | Categories, items, sizes, add-ons, prices, recipes and scheduled offers |
| Inventory | Stock, what to buy, deliveries, suppliers' accounts, counts, waste, recipes and history. See below |
| Customers | Everyone saved from a room, a booking or a sale: visits, hours played, money spent |
| Reports | See below |
| Expenses | Payments, cash out and monthly bills. See below |
| Staff | Accounts, roles, attendance and payroll |
| Settings | A searchable home with one page per subject |

**Orders board (off by default).** If someone else makes the drinks, turn on Settings → Sales → **Separate buffet screen**. It adds the board, the drinks ticket and the **Buffet** role. Once the buffet starts an order, taking something off it needs the owner or a manager, and what was taken off counts as waste.

## Reports
One date filter covers every page. The reports start with what a lounge earns from:

- **Summary** – income split into playtime and drinks & snacks, compared with the previous period, and what is left after costs.
- **Rooms & time** – for each room: times used, hours, money from playtime and drinks, and how busy it was. Also the busiest hours and how rooms were started (open time, set time, package).
- **Drinks & snacks**, **Customers**, **Money**, **Profit & costs** and **Staff** have their own pages.
- **Export** (print, PDF or Excel) gives the same figures. The PDF can also go to the owners' Telegram.

Paid sales use the payment date, and totals exclude tax. Stock becomes a cost when it is sold; a purchase counts once, on the day it arrives. Unpaid room bills and tabs are shown separately as money still owed.

## Roles
| Role | What they do |
|---|---|
| Owner | Everything, including permissions and staff tab prices |
| Manager | Runs the lounge: menu, stock, staff and reports, as the owner allows |
| Cashier | Rooms, quick sales, payments and their own shift |
| Attendant | Sees the rooms and sends drinks orders to them from a tablet. No payments |
| Buffet | Only with the separate buffet screen: marks drinks as started and ready |
| Employee | Attendance and pay only |

In Settings → **Owner & security** the owner ticks what each role may do, and can add roles of their own that work like a manager, a cashier or an attendant.

**Tablets and other PCs:** as the owner on the main PC, open Settings → **Linked devices**, allow devices on the lounge network and restart the app. Press **Link a device** for a 6-digit code (one device, 10 minutes, 5 tries), open the address shown on the tablet and type the code. **Unlink** locks a device out straight away.

## ⏱ Named shifts (Settings → Sales → Shifts)
For places where several people work the same shift: **By shift names and times** instead of naming each shift after the cashier who started it. The owner sets as many shifts as the place works (up to 12), each with a name and *from / to* times (a shift may run past midnight, e.g. 22:00 → 06:00). Until they are set, there are two: ☀️ Morning 06:00–16:00 and 🌙 Night 16:00–06:00. A shift started at sign-in gets the shift whose hours hold the time (in a gap between shifts, the one that started last); the Shift screen can switch it, and a shift started by hand from the Shift screen is chosen there (one button per shift). The setting is `shift_list` (JSON `[{ name, from, to }]`). Shifts saved before the names could be chosen (`morning` / `night`) keep their old names.

**Order numbers** start again from 1 every night at midnight (as before), or — *When all the shifts are over* — only when the first shift in the list starts, so a night shift past midnight keeps counting (with shifts named after the cashier: after every N shifts, `number_reset_shifts`). If the first shift didn't open for 30 hours, the next shift starts a new round. Each shift keeps where its round starts by order (`shifts.orders_before`), so two shifts opened in the same second can't mix their numbers. The name shows in the sidebar, on the sign-in screen, the Shift screen and history, the cash-up sheet, and the owners' Telegram messages and PDFs (with who opened it). Each sale is still recorded under the person who made it.

## Payment fees (Settings → Payments & tax)
Type a method name and press Enter or tap **Add**. Set each method’s fee beside its name. Cash is the only default. Add Card and any other methods you accept. Use × to hide an unused method and **Add back** to restore it with its saved fee. A method with recorded payments stays available, including after a refund. At shift close, count each transfer or wallet separately. Blank counts stay uncounted. Earlier shifts keep their original combined count. In Sales and Reports, select a payment method to see just its part of split bills. Sales uses the order creation date and includes tax. Reports uses the payment date and shows tips and sales before tax separately. The full Excel sheet includes each method’s amount and each custom method’s fee. Each payment keeps its own rate, including tips and split payments. Cash has no fee. Fees reduce net profit and appear by method in Reports, order details and the Sales spreadsheet. The customer pays the same total.

## 🧾 Tax (VAT) and the e-invoice (Settings → Payments & tax)
- **Tax %**, and **My menu prices already include the tax** (then the tax is taken out of the price: 115 at 15% = 100 + 15 VAT; otherwise it is added on top). Each order keeps the % and the way it was made with, so changing the setting never rewrites a bill. Reports count sales without the tax.
- **E-invoice (فاتورة إلكترونية), phase 1:** with the VAT number (15 digits, starts and ends with 3) and the registered business name, every paid customer receipt is a **simplified tax invoice** (فاتورة ضريبية مبسطة): title, seller name, VAT number, invoice number (INV-000123), date and time, items, total without VAT, VAT, total with VAT, and the **e-invoice QR code** (base64 TLV of seller, VAT number, time, total, VAT — the format the Saudi tax authority sets, scannable with its app). Switching it on with no tax set sets 15% included in the prices. In the code and database it is `zatca_on` / `zatcaInvoice`.
- **The invoice on the customer's phone:** with the online menu on (it gives the lounge its crft.live address), the invoice also prints a second QR under the tax QR, **"امسح لعرض فاتورتك — Scan to view your invoice"**. (The tax QR always stays on the paper: phase 1 needs it there.) It opens `crft.live/m/<your-lounge>/t/<code>`, and the customer sees the same invoice there, tax QR included, with a Save / Print button. crft.live keeps no copy: it passes the request to the lounge PC, which reads the invoice from its own database. So the page works while that PC is on and online, for up to a year after the sale. With QR tracking on as well, the same QR shows the order's progress above the invoice.
- **An issued invoice never changes:** with the e-invoice on, a paid sale can't be edited (✏️ Edit order is hidden, and the server refuses it). To correct one, ↩ Return it and ring up the right order as a new sale. A ↩ Return or ❌ Cancel of a paid invoice issues and prints a **simplified credit note** (إشعار دائن مبسط). It has its own number (CN-000001), the invoice it reverses and that invoice's date, the reason, the items, the total without VAT, the VAT, the refund with VAT, and its own QR with the same 5 fields. The invoice itself is kept as it was. Reprinting a returned order's receipt prints its credit note.
- **Not included — phase 2 (integration):** sending each invoice to the tax authority's platform with a cryptographic stamp needs the business to register the device with the authority (a one-time code from its portal), and is required only for the businesses the authority has called so far.

## Expenses and monthly bills

Choose **Expenses** and a month to see payments from the owner, bank and cash drawer. The **Recorded by** column shows the staff account that entered each payment. Select a name for the exact entry time, payment date, method and any associated stock receipt, bill or cash drawer details. Use **All staff** to see one recorder's entries and their total. **Monthly bills** separates the schedule creator from the person recording the payment. New entries preserve the displayed name at the time of entry. Older entries use the linked account's name at upgrade, or **Not recorded** when unavailable. Filter by payment type to see all drawer movements, including stock payments and refunds. The summary amounts can overlap. A repair paid from the drawer appears in both cash out and operating expenses and has one payment row.

- **Shift → Cash in / out** lets staff choose a business expense, an owner withdrawal or a transfer to the safe. All three reduce expected drawer cash. Only the business expense reduces profit. A transfer to the safe keeps cash in the business. Older manual cash out keeps its original expense treatment. Correct manual entries while the shift is open. Use **Inventory** for stock receipts and **Payroll** for salary payments.
- **Expenses → Monthly bill** sets a first month, amount, category and due day. A shorter month uses its final day. Backdating creates unpaid bills for earlier months. The navigation badge counts bills due today or earlier. **Monthly bills** shows outstanding bills, including earlier unpaid months when viewing the current month. Select **Mark paid** once and choose the source. A drawer payment creates the shift entry automatically. Avoid entering a second cash out for it.
- Edit an unpaid bill to correct that month, or skip it to remove that month's obligation. **Schedules** lets you change future amounts and due days, pause, resume or end a schedule. Paused months are skipped. Disabling **Settings → Sales → Monthly expenses** stops new bills and keeps existing ones available for payment.
- The default charges a bill to profit when paid. Select daily allocation when creating a schedule to charge the full month across its calendar days, even before payment. **Settings → Sales** can make that the default for new schedules. Expenses shows the full calendar month. Reports charges only the selected days and shows the payment separately. Daily rounding adds up to the original bill amount.

## Inventory
Stock is a **ledger**: every change is a movement (type, quantity, reason, user, reference, balance after) in `inventory_log`. Movements are never edited or deleted — mistakes are fixed with new movements. The stock number on each item is just the running total of its movements, and the *Stock trace* report checks that they agree.

- **Pages:** *Stock* (what you have, with each item's average price; what to buy, by supplier, ready to print, copy or receive) · *Purchases* (deliveries, bills to pay, the suppliers and their accounts, how each price moved) · *Counts and waste* (each count and what it was worth, waste by item and reason, where the stock went) · *Recipes and costs* · *History*. The figures on top of Stock open the page behind them.
- **Items** have a base unit (g, ml, pcs) and a separate *purchase unit* (1 Bag = 1 kg). Disabling keeps history; items with history can't be deleted; the base unit can't change once there are movements.
- **Products** are one of: *Made from ingredients* (a recipe), *Bought ready to sell* (a can of Pepsi — it owns its own stock and cost, is tagged "ready-made" in Stock, and is never offered as an ingredient). Ready-made products are set up from the Menu; ingredients from Inventory → Stock. A sale automatically creates one `sale` movement per ingredient, linked to the order. Cancelling/refunding adds `sale_reversal` movements (only for what's still outstanding, so it can never double-restore). Editing a recipe affects future sales only.
- **Insufficient stock:** the sale still goes through, stock goes negative, and management is alerted (toast, dashboard). Turn on *Settings → Products & inventory → Refuse sales when product or ingredient stock runs out* to block instead.
- **Purchases:** enter quantity × size × total cost; stock increases in base units and the item's **average price** follows: `new cost = (stock on hand × old cost + purchase cost) ÷ (stock on hand + purchased qty)`. Negative stock counts as 0 on hand.
- **Buying on account (pay later):** in *Receive delivery* choose **🗓 Pay later**, then choose the supplier or search for them. The stock and its cost go in at once, but no expense is recorded and the amount shows as owed under **Inventory → Purchases → Bills to pay**. Pay all of it or a part at any time, choose where the money is from, and it is recorded as an expense that day; a payment made by mistake can be undone. The owners get a message when you receive on account and when you pay.
- **Suppliers:** each supplier has an account under **Inventory → Purchases → Suppliers** (name, phone, note). A delivery names one of these accounts; when it is paid now the supplier is optional. The account shows what you got from them with the last price, what you paid, what you still owe, and every delivery and payment. An account with deliveries can't be deleted, only hidden, once nothing is owed. Supplier names typed before there were accounts get one by themselves.
- **A delivery entered by mistake:** open it from *Deliveries*, *Bills to pay* or *History*. **Correct** changes its amounts, prices, items, supplier or payment. **Remove** takes it out as if it never came. The stock, the average price, the bill and the money follow; a removed one stays listed with who removed it, when and why.
- **Stock counts and the profit:** Inventory → **Count stock** shows what each difference is worth at the average price. Tick **Put the difference in the profit** when stock was really used or lost: what is missing becomes a cost and extra raises the profit, on a line of its own in the reports. Leave it unticked when only the number was wrong. The next count starts with your last answer.
- **Waste** (cashiers may record) · **Adjustments** (reason required) · **Stock Count** (counted − system becomes an adjustment per item).
- **Prepared batches (sub-recipes):** mark an item as made in-house (e.g. Caramel Syrup = sugar + water), then *Make batch* consumes the components and adds the syrup; recipes use the syrup like any ingredient. Loops are rejected.
- **Print stock** (Inventory → Stock, manager): a receipt with everything in stock and its worth, or a **count sheet** with a blank box per item to count by hand, then enter the counts with *Count stock*.
- **History** is the record of what happened to stock: deliveries, waste and counts & fixes (who, when, how much, what it cost), with the money total on top and Excel export, plus a **Stock check** (started with + delivered − sold − wasted ± corrections = what you should have, next to the last physical count, with a one-click repair if a number ever disagrees with its history). What each product costs is in the **Recipes** tab; current stock levels are on the Stock tab (Print / Excel).
- Existing data is migrated automatically on first start (old restocks/count fixes keep their history; stock that had no history gets an "opening balance" movement).

## ☁️ The lounge in the cloud (Settings → Cloud & branches)
Two switches, both off until the owner turns them on. The PC has to be signed in with a crft account, not an activation key.

**1. The cloud copy.** crft Play locks the whole database on this PC (compressed, AES-256-GCM) and sends it to crft.live at most every 5 minutes when something changed, once a day even if nothing did, and when it closes. With no internet it waits, and sends when the line is back.
- **A new or broken PC:** install the app and sign in with the crft account. It asks *What should this PC open?* and lists the account's lounges. Choose one and it opens as it was last saved. Data already on that PC is saved first as `backups\before-import-…`, and the lounge's old PC is signed out.
- **Another lounge:** sign in with the same account on its PC and choose *Start a new branch*. It can start with another lounge's menu, rooms and settings, with its own stock, staff, customers and money. Max includes one lounge. Each extra one is paid for (the price is on crft.live/buy) and uses one of the subscription's PCs.
- **Reports from anywhere:** Reports → **All branches** shows the lounges side by side and all together, playtime first. `crft.live/owner` shows the same on a phone, with who is playing now, even when the PCs are off.
- **The full system from anywhere:** from `crft.live/owner` the owner opens a lounge in a browser and changes its menu, prices, stock, staff and settings with their usual password. A change reaches the lounge PC within 2 minutes, or waits until it is on. If the same thing was changed at the lounge meanwhile, the lounge's change stays and the owner sees why. Selling and room clocks stay at the lounge, unless it is always on.

**2. Always on (Max plan).** The lounge itself runs on crft's server, and the lounge PC becomes one of its tills.
- **Any tablet or phone** starts rooms and sells with a link from Settings, without an app, also when the lounge PC is off. The online menu and booking go on too.
- **No internet at the lounge:** the PC goes on by itself with the rooms, sales and shifts. When the line is back, both sides are joined.
- **The same room used in both places while the line was down:** no playtime is lost. One clock stopped on both sides is one bill. Two clocks started for the same time are both kept, and the owner is asked to check them, because only the lounge knows whether it was one group or two.
- **PlayStations and printing** go through the lounge PC. While it is off the clocks go on, but no PlayStation is switched and nothing prints, and the tablets say so. With the internet down, the PC keeps switching the PlayStations.
- **A lounge with no PC:** the owner opens `play.crft.live` on a tablet, signs in with the crft account and starts there. A PC can join later.

**Who can read it:** the key is on the lounge's PC (`data\cloud.key`) and with the crft account, locked with a secret of crft's server. That is what lets the owner sign in on a new PC, and it means crft's server is able to open the copies. The app says so before it is switched on, and so does the privacy policy. Switching the cloud copy off deletes it from crft.live, and the data on this PC stays. crft.live keeps the latest copy and one per day for 7 days. After a subscription has ended, a copy that has not been sent for 60 days is deleted.

How the server works is in [cloud-host/README.md](cloud-host/README.md).

## Telegram — alerts and the owners' bot (Settings → Telegram)
One Telegram bot (made free with @BotFather) talks to one chat: the owner's own chat with the bot, or a group with the owners in it (make the bot an **admin** of the group, or it only sees messages starting with "/"). Paste the token, press **Find my chat**, Save, and *Send a test message*. crft Play must be open and online; turn on "Start crft Play by itself" so it comes back after a restart.
- **Alerts:** an ingredient **runs low** or **runs out** (once per drop), and **important events**: a shift **started** and **ended** (with the cash expected/counted/short/over — followed by the **full shift report as a PDF**), **cash in / out**, **stock bought**, a drink **put on a tab**, an **expense**, an order **refunded or remade**, stock corrections, counts, batches, new items, a **tab paid**, **salary paid**, waste reaching the lounge’s alert amount, and backup failures. Also something **bought at a higher price** than last time (5% or more, with the menu items it affects), **a discount someone gave** (for a room: when its clock stops, with who gave it) and **the day's summary** just after midnight: money, playtime and money per room, the same figures as Reports for that day. If crft Play was closed or offline then, it is sent when it is next open (up to a week back; days with nothing are skipped). Each can be switched off.
- **Questions:** `الأوض` (who is playing now), `مخزون`, `مخزون كله`, `وردية`, `تقرير` (`امبارح / اسبوع / شهر`), and PDF files: `مخزون pdf`, `وردية pdf` (`وردية 12 pdf`), `تقرير pdf`. English: /stock, /shift, /report, /stockpdf, /shiftpdf, /reportpdf.
- **Changes** (each repeated with ✅ / ❌ buttons, done only on ✅): `سعر` (price), `خلص` / `رجع` (item off / back on the menu), `استلام` (a delivery), `تصحيح` (stock typed wrong), `مصروف` (expense), `خصم` (cashier's max discount). In a group only the group's admins can make changes and only the person who asked can press ✅; changes are recorded with their Telegram name.
- **Buttons instead of typing:** a keyboard stays under the chat — 🎮 الأوض · 📦 مخزون · 💰 وردية · 📊 تقرير · ✏️ تعديل · 📄 ملفات PDF · ❓ مساعدة (send `/start` or `مساعدة` if it is not showing). **✏️ تعديل** opens buttons for every change: pick the item or ingredient from a list (by category, in pages), then tap a quick amount (price ±5/±10, 1/2/3/5/10 units, discount %) or type the number. The buttons only put together the same command you would type and go through the same ✅ confirmation, admin-only rule and change log. **📊 تقرير** and **📄 ملفات PDF** offer every report and file as buttons.
- The token is stored only in the local database and never sent to cashier screens. Sending happens in the background and never blocks a sale.

## Online menu, orders from the room and booking (Settings → Online menu) – Max plan
One QR for every room and the counter: **crft.live/m/<your-lounge>**. Customers open it on their own mobile data.

- **Menu:** prices, sizes and sold-out items are always today's.
- **Orders from the room:** the customer picks items, **chooses the room they are in** and sends. The cashier gets a sound and an orange button, checks the order and accepts it, and it goes on that room's bill. Someone not in a room chooses the counter and pays when collecting. Ordering works only while a shift is open, and prices always come from crft Play, never from the phone.
- **Booking:** with online booking on (Settings → Rooms & time), customers can ask for a room; the request waits in **Reservations** until it is accepted.
- **Tracking:** the receipt's QR can show the order's progress for 24 hours.
- **Limits:** one phone may have 1 order waiting and 4 an hour, at most 30 items each, and crft.live stops floods before they reach the PC.
- **No internet:** the till works as always. Customers still see the last menu, without ordering.

crft.live passes these pages to the lounge PC through a line the PC keeps open; nothing on the PC listens on the internet, and customers can never reach the till.

## Sign-in & shifts
The sign-in screen has a staff drop-down (names only, no roles) and a typed password. There is one drawer and one person answers for it:
- **A cashier signing in starts their shift** (or resumes their own if they signed out and back in). They set the opening cash right away (🔓 Opening cash on the Shift screen).
- **If another cashier's shift is open, signing in is refused** with a message naming who has it. It has to be ended — the owner counts the drawer — before the next cashier can start theirs. The sign-in screen shows who has the shift open.
- **A manager signs in without a shift being started.** From the **Shift** page they can **start a shift of their own** when none is open (then sell on it). When a cashier's shift is open, a manager **can sell on it** — the sale goes into that shift's drawer under the manager's name — and can also do cash in/out and end it. Other cashiers can't sell on a shift that isn't theirs.
- **Every shift has a number (#5)** shown in the sidebar (`Shift #5 · Dana`), on the Shift screen, in the order window, on the cash-up sheet, in messages to the owners and in the sign-in banner. **Shift history** (manager, on the Shift screen): pick a period (Today / 7 days / 30 days / dates) and see every shift that was running in it — Shift, Cashier, Started, Ended, Orders, Takings, Cash out, Drawer, Counted, Over/short. Click a row for the full story: who worked it and for how long, money in, money out, the drawer and card/transfer checks, and every cash in/out with who did it and when, plus a Print cash-up sheet button. **🔐 Sign-in log** lists every sign-in, failed attempt and sign-out.
- Signing out leaves the shift open. **End shift** shows cash sales, card / transfer sales, opening cash and cash in/out, what the drawer should hold, then asks for **Cash counted** and **Card / transfer counted** and shows the difference as you type. Leave a box blank to end without counting it. A cash-up sheet prints by itself, and the cashier is signed out.

## It is an app, not a website
crft Play always opens on the sign-in screen (the sign-in is forgotten when the app closes, so a new person never lands in the previous person's session). Receipts, tickets and the cash-up sheet go silently to the receipt printer; reports, payslips and the month sheet open the normal Windows print window (choose any printer or Save as PDF). F5 does not reload, text on screen can't be highlighted or dragged, and links never open inside the window.

## Safety & reliability
- Website access starts automatically on an installed main PC with an active CRFT Max account. Sign in at [CRFT Remote](https://remote.crft.live) and then sign in to crft Play. Local pairing is separate.
- **Local network access starts switched off.** By default the app does not listen on the Wi-Fi network, and it only answers requests addressed to `localhost` — so a web page open in a browser on this PC can't reach it by pointing its own web address at this computer ("DNS rebinding").
- **Passwords:** typed in (4–40 characters, letters and numbers both fine). Nobody is forced to change their password. Anyone can change their own from the sidebar.
- **No double charges:** a sale carries a one-time key, so a double-click (or a retry) can never create two orders; buttons lock while they work.
- **Discount limit:** cashiers can give up to the limits set in Settings → Payments & tax → Discounts, a percentage (default 20%) and, optionally, a maximum in the lounge currency per order; either limit stops a bigger discount. Managers have no limit. Prices and amounts are range-checked.
- **Overnight shifts:** a shift left open from an earlier day is flagged when the cashier signs in.
- **Errors never take the app down.** They are written to `data\logs\play.log`.

## Your data and its security
The installer installs crft Play for the signed-in Windows user (in `%LOCALAPPDATA%\Programs`), and the installed app keeps **everything in the `data` folder next to its .exe** — the database (`play.db`), `backups\` and `logs\`. (If that folder can't be written to, it uses `%LOCALAPPDATA%\Kur\data` instead.) The data folder is **locked to that Windows account** (other accounts on the PC cannot open, copy or delete it), and Settings → Data & backup has **🔒 Encrypt the data (Windows)**, which encrypts it with Windows file encryption (it takes effect the next time crft Play starts). **If Windows is reinstalled or that Windows account is deleted, encrypted data cannot be opened again** — and use a Windows password so the lock means something. Installing a new version keeps the data folder; uninstalling warns first, because it deletes it.

The `Kur` folder and `play.db` filename come from the first name of the shared till. Upgrades use them to find the existing records.

**Backups** (`data\backups`): `crft-play-<date>.db` is refreshed every hour and each time crft Play closes (30 days kept), and a `startup-*.db` safety copy is taken before every launch (last 5 kept). When crft Play closes it also folds its write-ahead log into `play.db`, so that one file on its own holds everything. Settings → Data & backup shows the latest backup and backs up on demand.

**Second copy (recommended):** those backups are on the same disk as the database, so a broken disk or a stolen laptop takes them too. In Settings → Data & backup → **📀 Second copy**, choose a USB stick, an external disk or your OneDrive / Google Drive folder: every backup is then also copied into `<that folder>\crft Play backups` (30 days kept). The copy runs in the background, and if it fails (stick unplugged, disk full) Settings shows it in red, the owners get one Telegram alert every 6 hours, and the manager is told at sign-in.

**Warnings at sign-in:** a manager signing in is told straight away if the database check found a problem, if no backup has been made for 3 hours, or if the second copy is failing.

**Moving to another PC, or going back to a backup:** Settings → Data & backup → **📂 Open a data file…**, then choose the `play.db` you brought (from a download, a USB stick or a Drive folder) or a file in `backups`. crft Play checks it, shows what's in it next to the data on this PC, and after **Open this data** saves the current data as `backups\before-import-<date>.db` and restarts on the chosen file. Sign in with the staff names and passwords from that data. The original file is left as it was, and a play.db copied while crft Play was still open works too if its `play.db-wal` is next to it. A second-copy folder that doesn't exist on the new PC is cleared, so choose it again.

**By hand:** close crft Play, delete `play.db-wal` and `play.db-shm` in the data folder (if they are there), then copy a backup into the data folder and rename it `play.db`.

`npm start` (development) keeps its own separate data in `%APPDATA%\crft Play\data`.

## Moving from crft Play 1
On its first start crft Play 2 looks for `cyber.db` in its data folder (`%APPDATA%\PlayStation Cyber\data`) and brings over people and passwords, rooms, packages, products, stock and its history, customers and debts, reservations, shifts, bills and expenses into `play.db`. It reads a copy: `cyber.db` is never changed. It happens once, only into an empty `play.db`, and either all of it comes over or none of it.

Not brought over: one person's own extra permissions (set them per role in Settings → Owner & security), printer choices, and the Telegram connection.

## For developers
Use Node.js 24 and install with `npm ci`. `npm start` runs the desktop app and `npm run server` the server on its own.

| Command | What it runs |
|---|---|
| `npm test` | The core suites, each in its own process with its own empty data |
| `npm run test:ui` | Window tests: `settings-home`, `till-ui`, `lounge-ui` (every screen in English and Arabic, on a PC and a phone), `consoles-ui` (PlayStation control, with a pretend PlayStation), and `inventory-ui`, `suppliers-ui`, `delivery-fixes-ui` and `count-ui` for the Inventory |
| `npm run test:full` | Release files, core suites and window tests |
| `npm run format:check` | Prettier |
| `npm run dist` | Builds `dist\crft Play Setup <version>.exe` after the release check and core tests |

One suite on its own: `node -r ./tests/isolate.js tests/lounge.js`. New suites are listed in `tests/run.js`.

| Folder | What is in it |
|---|---|
| `server.js`, `backend/` | The local server: orders, payments, stock, staff, reports |
| `backend/lounge/` | `rooms.js` the clock, packages, moving, one bill for two rooms · `bookings.js` reservations and requests from phones · `guest-pages.js` the customer's booking page · `consoles.js` and `playstation/` turning the PlayStations on and off · `old-play.js` the move from crft Play 1 |
| `backend/reports/` | `playtime.js` the rooms' figures, `sales.js`, `profit.js`, `breakdown.js` |
| `public/` | The screens. `index.html` loads the scripts in order; `ar.js` holds the Arabic |
| `public/lounge/` | `rooms.js` the Rooms screen and starting a room · `clock.js` the clock on a room's bill · `room-setup.js` · `console-setup.js` · `reservations.js` · `room-reports.js` · `pricing.js` how time becomes money (used by both sides) |
| `main.js`, `preload.js`, `desktop/` | The Windows app and printing |
| `phone.js`, `online-menu.js`, `telegram.js` | Customers' phones and the owners' bot |
| `tests/` | Tests |

The till underneath is shared with crft's other apps, so some names in the database still say `cafe` (a room is a row in `cafe_tables`). They are kept on purpose: renaming them would break existing data. New server files must be added to `build.files` in `package.json`; `tests/local-release.js` checks this.
