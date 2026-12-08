# Veronica user guide

This guide is for the business owner. It needs no technical knowledge. For installing Veronica on a phone or computer, see [Getting started](INSTALL_AND_START.md).

## The website and the "local" copy: which one do I use?

- **The website (the hosted app)** is what you use every day, on all your devices, at the address you were given (for example `https://your-business.onrender.com`). Your clients and cleanings live on that server, and every phone and computer shows the same schedule.
- **A copy running on a computer ("local" or "development")** is only for whoever maintains Veronica, to test changes. It has its own separate data, and nothing done there appears on your phone. You never need to start a server to use Veronica.

## The four places

The menu has four places: **Today**, **Calendar**, **Clients** and **Settings**. The big **Add Cleaning** button is always at the top.

## Every day

**Start the day on Today.**
- Today shows the next cleaning, then every cleaning booked for today with its time, client and how long it takes ("cleaning time only, no driving time"). A short look at tomorrow follows.
- Tap a cleaning to open it. From there:
  - **Call** or **Text** (**Text Customer** on the cleaning page) opens your phone's own app. You press Send or Call yourself; Veronica never sends anything on its own.
  - **On My Way** opens a text with your On My Way message filled in.
  - **Directions** opens your maps app at the client's address.
- Private client notes (gate codes, keys) are shown only on the cleaning and client pages. They are never put into a text message.

**When a cleaning is finished,** tap **Complete** on the next-cleaning card on Today, or **Mark Complete** on the cleaning itself. If you tap it by mistake, use **Undo** in the message on Today, or **Mark Not Completed** on the cleaning.

**When you are paid,** tap **Mark Paid** and pick the day the money arrived (today is filled in). If you picked the wrong day, use **Change date** on the payment. **Mark Unpaid** reverses a payment, and the history keeps a record of it.

**To book a cleaning,** tap **Add Cleaning**.
- There are only three things to fill in: **Client**, **Date** and **Time**. Typing a new name creates the client.
- For a client you already have, their usual price and length are filled in for you.
- **More options** has the address, phone, price, length, notes and **repeat** (every week, every 2 weeks or every month).
- If the time overlaps another cleaning, Veronica says so before saving, and you choose whether to book it anyway.

**To change a cleaning,** open it:
- **Reschedule** changes the day or time (then **Move Cleaning**).
- **Edit** changes the price, length or notes (then **Save Changes**).
- **Cancel Appointment** cancels it. It stays in the history as Canceled; nothing is ever deleted.
- **Stop Repeating After This** ends a repeating cleaning without touching the ones already done.
- For a repeating cleaning, Veronica asks: **Only this cleaning**, or **This and all later cleanings**. Completed and paid cleanings are never changed by that.

## Clients

- **Clients** lists everyone. Search by name, phone or address.
- A client's page shows their phone, address, usual price, usual length, preferences, private notes, upcoming cleanings and past cleanings with paid or unpaid status.
- **Remove Client** hides a client who no longer books. Their history stays. **Bring Back** returns them to the list.

## Money

Open **Money** from Today or Settings ("See money for the week, month or year").
- Choose **Day**, **Week**, **Month** or **Year**, and move with **Previous** and **Next**.
- It shows the money received (counted by the day it arrived), what the cleanings in that period were expected to bring, and what is **still unpaid**.
- **Download CSV** saves a spreadsheet with dates, client names, prices and payment dates only (no addresses, phone numbers or notes). **Print** prints the page.
- These figures are an operational summary from Veronica, not a tax statement.

## Calendar

**Calendar** shows a **Week** or a **Month**; tap a day for its cleanings, or **Add Cleaning** under any day. **Print Schedule** prints a simple schedule; private notes are left out of the printout.

## Using several devices

You can have Veronica open on your phone and your computer at the same time. A change made on one appears on the other within about 15 seconds, and right away when you switch back to it. If two devices change the same cleaning at once, the first change is kept. The other device is told it was changed elsewhere and shown the latest version. Nothing is silently overwritten.

## Without a connection

- Normally Veronica needs a connection. With none, it says **You're offline** and changes cannot be saved.
- On your **own** phone you can turn on **Settings → Offline schedule on this device**. When the connection drops, you then still see today's and tomorrow's cleanings (time, length, status and a short name such as "Maria G."). You can mark today's cleanings complete, and they are sent when the connection returns.
- No addresses, phone numbers, notes or money are kept on the phone.
- Do not turn it on for a shared or borrowed device. **Turn Off and Delete**, or **Sign Out**, removes it from the device.

## Backup routine (please do this)

1. **Once a week** (and before any big change): **Settings → Download Backup**. This saves a file named `veronica-backup-YYYY-MM-DD.json`.
2. Keep that file somewhere safe and private **outside** Veronica's server, for example your computer plus a cloud drive. It contains your customers' private information.
3. The hosting service also takes daily snapshots by itself. The weekly download is your own extra copy.
4. Restoring a backup is a technical job. Whoever maintains Veronica follows the "Restoring Veronica" steps in the technical README. A restore first saves the current data, so it can be undone.

## Settings

- **Business:** business name, owner name and business phone.
- **Scheduling:** business time zone and how long a cleaning usually takes.
- **Messages:** your reminder and On My Way wording. The example under each shows exactly what a client receives. Then **Save Settings**.
- **Money:** a link to the money summary.
- **Backup → Download Backup:** see the backup routine above.
- **Install Veronica:** the steps for the device you are using.
- **Offline schedule on this device:** see "Without a connection".
- **This device → Sign Out:** use it on any shared or borrowed computer. It also deletes any offline schedule on that device.

## When something goes wrong

| What you see | What to do |
|---|---|
| **You're offline** | Check Wi-Fi or mobile data. Veronica reconnects by itself, or tap **Try Again**. |
| **Asked for the password again** | Type it again. This happens after signing out or after the password was changed. |
| **"This was changed on another device, so your change was not saved."** | Your screen was out of date. It now shows the latest; make your change again if it is still needed. |
| **"This time is already booked"** | Pick another time, or book it anyway if the overlap is intentional. |
| **A new version is ready** | Finish what you are typing, then tap **Reload**. **Later** is fine too. |
| **A blank or stuck screen** | Close Veronica completely and open it again (on a computer, press F5 or Cmd+R). |
| **An error on every device** | The server may be restarting after an update. Wait two minutes. If it continues, contact whoever maintains Veronica. |

Your data lives on the server. Losing or resetting a phone does not lose any clients or cleanings: open the website and sign in again.
