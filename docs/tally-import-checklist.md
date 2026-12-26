# Tally Manual Import Test Checklist (PaperLedger Beta)

> All PaperLedger export profiles are labeled **"Not yet verified with real files"** until tested in real Tally installations and confirmed here.

## Before You Start
1. **Use a dummy / backup company copy first.** Never test first on live books.
2. **Educational Mode Warning:** Tally Educational mode only accepts voucher dates on the **1st, 2nd, and 31st** of a month.
3. For each Tally version you have (`TallyPrime current`, `TallyPrime earlier`, `Tally.ERP 9`, `Tally 9`, `Tally 7.2 / 8.1`):
   - Download the **3-voucher sample XML** for that matching profile.
   - If using new ledgers, choose **Masters + Vouchers (2 files)** and import **Masters FIRST**.

## Steps Per Tally Version
- **TallyPrime:** `Alt + O` (Import) → `Masters` (if applicable) → then `Transactions` → select XML file.
- **Tally.ERP 9 / Tally 9 / Legacy 7.2–8.1:** `Gateway of Tally` → `Import of Data` → `Masters` (if applicable) → then `Vouchers` → enter full path.

## Verify After Import
1. Check import summary (`Created`, `Altered`, `Exceptions`) and inspect `tally.imp` for errors.
2. Open **Day Book** / **Bank Ledger** in Tally and confirm:
   - Exact voucher count matches (3 for sample file).
   - Dates match statement dates.
   - Payment entries **debit counter-ledger, credit bank** (`ISDEEMEDPOSITIVE=Yes`, negative `AMOUNT` for debit).
   - Receipt entries **debit bank, credit counter-ledger**.
   - Closing bank balance matches statement to the paisa.
   - Narration, UTR/cheque reference, and special characters (`& < > " '`, ₹) display cleanly.
3. Try importing the **exact same sample file a second time** in the dummy company and note whether Tally skips/overwrites (by `GUID`/`REMOTEID`) or creates a duplicate.
4. Report back: **Tally version + release**, **encoding used** (`UTF-8` vs `UTF-16 LE`), **Yes/No**, and any error message from `tally.imp`.
