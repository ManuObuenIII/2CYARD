/**
 * Live Fleet & Manpower Status Dashboard — server side (Code.gs)
 *
 * Every function the browser can call (no trailing underscore) checks a
 * server-side session token first. Helpers ending in "_" are private:
 * Apps Script does not let google.script.run call them.
 */

// ==========================================
// 0. CONFIGURATION
// ==========================================

const SPREADSHEET_ID = "13Dxa66_YNekIG8xjJtNdB8vBMtoeWx_8C02-c_Myb48"; // blank = bound spreadsheet

const USERS_SHEET_NAME = "USERNAME";
const FLEET_SHEET_NAME = "STATUS";
const MANPOWER_SHEET_NAME = "EmployeeLog";
const VISITOR_STATUS_SHEET_NAME = "VISITOR STATUS";
const PLATE_SHEET_NAME = "PLATE";
const MANPOWER_LIST_SHEET_NAME = "MANPOWER";
const TRUCK_ASSIGN_SHEET_NAME = "TRUCK ASSIGN";
const FUEL_SHEET_NAME = "FUEL";

// Fuel tab: columns are found by their row-1 titles, so the sheet layout can change freely.
const FUEL_COLUMN_PATTERNS = {
  date: /^(date|time\s*stamp|timestamp|date\s*\/?\s*time|fuel\s*date|transaction\s*date)/i,
  // whole words only: "Unit Price" is not the plate, "Operator" is not the price ("rate")
  plate: /plate|^unit(\s*no\.?)?$|\btruck\b|\bvehicle\b/i,
  liters: /lit(er|re)s?|^ltrs?\.?$|volume|\bqty\b|quantity/i,
  odometer: /odo|mileage|km\s*reading/i,
  amount: /amount|total|cost|\bphp\b|peso/i,
  price: /price|per\s*lit|\/\s*l\b|\brate\b/i
};

// On-site fuel tank. Each delivery is logged on this sheet (created automatically); every FUEL
// row dated on/after the first delivery is taken out of the tank. Balance below TANK_LOW_LITERS is flagged.
const TANK_SHEET_NAME = "FUEL TANK";
const TANK_HEADERS = ["DATE", "LITERS", "AMOUNT", "SUPPLIER", "REMARKS", "ADDED BY", "ADDED AT"];
const TANK_LOW_LITERS = 1000;
// Lowest acceptable fuel consumption. Fill-ups below this are flagged.
const MIN_KM_PER_LITER = 1.5;
// Fill-ups of the same truck within this many minutes of the first one count as ONE refuel
// (liters added together, highest odometer reading used).
const REFUEL_MERGE_MINUTES = 60;
// How many of the newest fuel rows are sent to the page (filtering by date/plate works within these).
const FUEL_LIMIT = 3000;

// Account types (USERNAME column C, case-insensitive) allowed to sign in to THIS dashboard.
// Add "operation" etc. here if those roles should also get in.
const DASHBOARD_ROLES = ["admin", "tala", "maintenance", "operation", "dispatcher", "tala controller", "hr"];
const FUEL_ROLES = ["admin", "hr", "maintenance"];   // Fuel tab: refuel log, edits, tank refills
const HR_ROLES = ["admin", "hr"];   // Manpower Garage Status + Manpower List (add / edit people, records, IDs)
// Roles with full access (every tab, every edit).
// TALA: Fleet Status + Analytics. MAINTENANCE: Fleet Status + Fleet + Truck Assignment + Analytics.
const ADMIN_ROLES = ["admin"];
const USER_ROLES = ["admin", "hr"];   // Users tab: HR manages every account except Admin accounts
// Roles that may use the TALA column actions on Fleet Status.
const TALA_ROLES = ["admin", "tala"];
// Roles that may change the 2C column on Fleet Status (OPERATION sees Fleet Status only).
const OP_ROLES = ["admin", "operation"];
const CONDITION_ROLES = ["admin", "dispatcher"];          // CONDITION column on Fleet Status
const CONDITION_VALUES = ["BARE", "EMPTY", "LOADED"];
const FLEET_2C_COL = 8;        // STATUS column H = 2C
const FLEET_UPDATED_BY_COL = 17; // STATUS column Q = updated by (nickname), as the Operation Status app does
// 2C choices by the truck's CONDITION (STATUS column F). The pop-up offers / the server accepts only these.
const OP_STATUSES_BY_CONDITION = {
  EMPTY:  ["WITH PRE-ADVISE", "WAITING PRE-ADVISE"],
  BARE:   ["WITH GATEPASS", "WAITING FOR GATEPASS"],
  LOADED: ["WAITING DELIVERY TIME", "UNLOAD TO TALA"]
};
const OP_LOG_SHEET_NAME = "2C LOG";
// Roles that may change the MAINTENANCE column on Fleet Status.
const MAINT_ROLES = ["admin", "maintenance"];
// Choices offered when the MAINTENANCE column is clicked (written as-is to STATUS column G).
const MAINTENANCE_OPTIONS = ["ROADWORTHY", "ROADWORTHY WITH MINOR REPAIR", "FOR REPAIR", "PENDING PARTS", "LINE-UP"];
const FLEET_MAINT_COL = 7;     // STATUS column G = MAINTENANCE
// Every maintenance change (with its optional remarks) is recorded here (sheet is created on first use).
const MAINT_LOG_SHEET_NAME = "MAINTENANCE LOG";

// TALA actions. `when` = CONDITION the truck must have; `condition` = new CONDITION ("" = unchanged);
// `tala` = text written in the TALA column of the STATUS sheet.
const TALA_ACTIONS = {
  "LOADED CV":       { when: "BARE",  condition: "LOADED", tala: "LOADED CV" },
  "EMPTY CV":        { when: "BARE",  condition: "EMPTY",  tala: "EMPTY CV" },
  "NO AVAILABLE CV": { when: "BARE",  condition: "",       tala: "NO AVAILABLE CV" },
  "UNLOAD":          { when: "EMPTY", condition: "BARE",   tala: "UNLOADED" }
};
const FLEET_CONDITION_COL = 6; // STATUS column F = CONDITION (Bare / Empty / Loaded)
const FLEET_TALA_COL = 9;      // STATUS column I = TALA
// TALA "Available Report" uploaded by TALA CONTROLLER accounts (each upload replaces the sheet;
// every upload is also listed in TALA UPLOADS). Shown as container counters on Fleet Status.
const TALA_UPLOAD_ROLES = ["admin", "tala controller"];
const TALA_VIEW_ROLES = ["admin", "operation", "dispatcher", "tala controller"];
const TALA_CONTAINERS_SHEET_NAME = "TALA CONTAINERS";
const TALA_UPLOADS_SHEET_NAME = "TALA UPLOADS";
const TALA_MOVES_SHEET_NAME = "TALA 2C MOVEMENTS";   // ledger of the uploaded TALA Movements Reports (IN = stored, OUT = pulled out)
const TALA_MOVE_HEADERS = ["KEY", "MOVE", "DATE TIME", "CONTAINER NO.", "SIZE", "SHIPPING LINE", "CONDITION", "CONSIGNEE",
                           "DRIVER", "PLATE NO", "PRINCIPAL", "TRUCKING", "FILE", "UPLOADED AT", "UPLOADED BY"];
const TALA_2C_LIMIT = 100;   // containers 2C may store at TALA (balance = limit − stored)
// Containers stored by 2C (20-footer / 40-footer), typed in by the TALA CONTROLLER; every update is a new row.
const TALA_CONTAINER_HEADERS = ["PRINCIPAL", "SHIPPING LINE", "CONTAINER NO.", "SIZE", "DAYS STORED", "CONDITION", "CLASSIFICATION",
  "LOCATION", "DESTINATION", "LCT", "DRIVER", "BOOKING DATE", "BOOKING TIME", "QUEUE", "DATE OUT AND TIMESTAMP", "STATUS", "COMMENTS"];
// Every TALA action is also recorded here (sheet is created on first use).
const TALA_LOG_SHEET_NAME = "TALA LOG";

// Newest rows sent to each Activity Log tab per refresh (keeps the 10s refresh fast).
const LOG_LIMIT = 300;

// Sessions live in CacheService (fast, but it forgets after 6 hours at most) with a copy in Script Properties,
// so a login survives up to SESSION_IDLE_HOURS without activity (a guard's whole shift, an overnight break).
const SESSION_SECONDS = 6 * 60 * 60;
const SESSION_RENEW_MS = 15 * 60 * 1000;
const SESSION_IDLE_HOURS = 24;

// The assembled dashboard is cached and shared by every open tab for this long.
// With 5 admins polling every 10s, the sheets are read ~once per window instead of 5×.
// Writes made from this dashboard clear the cache immediately.
const DASH_CACHE_SECONDS = 8;

// Columns actually used per sheet (reads stop here instead of the whole data range).
const COLS = { USERS: 7, FLEET: 12, MANPOWER_LOG: 7, VISITOR: 9, ASSIGN: 4, PLATE: 2, MANPOWER_LIST: 11 };

const MAX_LOGIN_ATTEMPTS = 5;          // failed logins before a temporary lock
const LOGIN_LOCK_SECONDS = 15 * 60;
const MAX_OTP_ATTEMPTS = 5;            // wrong OTP entries before the OTP is voided
const OTP_COOLDOWN_SECONDS = 60;       // minimum gap between OTP emails per address
const OTP_MAX_PER_HOUR = 20;           // OTP emails per hour for ALL addresses together (protects the MailApp quota)
const MIN_PASSWORD_LENGTH = 6;

// Optional Drive folder ID for uploaded user photos (blank = Drive root of the executing account).
const PHOTO_FOLDER_ID = "";
// Optional Drive folder ID for manpower QR codes and digital IDs (blank = same as PHOTO_FOLDER_ID).
const ID_FOLDER_ID = "";

// Store new/changed passwords as salted SHA-256 hashes.
// Keep FALSE until every other portal that checks USERNAME passwords understands the
// "sha256$salt$hash" format, otherwise those portals will reject the new passwords.
// Once true, existing plain-text passwords are upgraded automatically at next login.
const HASH_PASSWORDS = false;

// Portal per account type: site link sent in the welcome email, and the Google Site's Drive
// file ID — the new user is added as a viewer of that file so they can open the site.
// Admin, TALA, Maintenance and Security use public GitHub Pages portals, so there is no Drive file to share.
// (Merged from the standalone "Add User" app, which this dashboard now replaces.)
const PORTAL_SITES = {
  admin:       { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" },
  security:    { url: "https://manuobueniii.github.io/2CSECURITY/", fileId: "" },
  tala:        { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" },
  maintenance: { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" },
  operation:   { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" },
  dispatcher:  { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" },
  "tala controller": { url: "https://manuobueniii.github.io/2CYARD/", fileId: "" },
  hr:          { url: "https://manuobueniii.github.io/2CYARD/",     fileId: "" }
};

// PLATE column B = designation (TRAILER TRUCK, SERVICE CAR, or any new one typed in).
// Trucks whose designation is listed here are never offered in Assign Truck (lower-case).
const UNASSIGNABLE_DESIGNATIONS = ["tala"];

// Extra truck details on the PLATE sheet. Each is located by its row-1 header;
// a missing header is added after the last used column the first time a truck is saved.
const PLATE_DETAIL_FIELDS = [
  { key: "make", title: "MAKE", pattern: /^make$/i },
  { key: "displacement", title: "DISPLACEMENT", pattern: /^displacement$/i },
  { key: "unit", title: "UNIT", pattern: /^unit$/i },
  { key: "yearModel", title: "YEAR MODEL", pattern: /^year\s*model$/i },
  // liters the truck's fuel tank holds: a refuel above it is flagged (blank = the general limit in Email Reports)
  { key: "tankCapacity", title: "TANK CAPACITY (L)", pattern: /^tank\s*(capacity|size)/i, optional: true }
];

// Hiring date on the MANPOWER sheet, also located by its row-1 header (added if missing).
const HIRE_DATE_TITLE = "HIRING DATE";
const HIRE_DATE_PATTERN = /^(hir(e|ing)\s*date|date\s*hired)$/i;

// QR code and digital ID links on the MANPOWER sheet (located by row-1 header, added if missing).
// The QR code holds the employee's name, the same text the gate logs use.
const MP_QR_TITLE = "QR CODE";
const MP_QR_PATTERN = /^qr(\s*code)?$/i;
const MP_ID_TITLE = "DIGITAL ID";
const MP_ID_PATTERN = /digital\s*id|id\s*card/i;
// Back of the ID card (address, contact, person to notify in case of emergency).
const MP_IDBACK_TITLE = "ID BACK";
const MP_IDBACK_PATTERN = /^(digital\s*)?id\s*back$|^back\s*(of\s*)?id$/i;
// Details printed on the back of the ID. Missing headers are added to the MANPOWER sheet automatically,
// so the Add / Edit Manpower form shows these boxes.
const MP_DETAIL_COLS = [
  { key: "address", title: "ADDRESS", pattern: /^(?!.*e-?mail).*address/i },   // home address, never "EMAIL ADDRESS"
  { key: "emergencyName", title: "EMERGENCY CONTACT PERSON", pattern: /emergency.*(person|name)|person\s*to\s*notify/i },
  { key: "emergencyNumber", title: "EMERGENCY CONTACT NUMBER", pattern: /emergency.*(number|no\.?$|#|phone|mobile|cel)/i },
  // the DISPATCHER user (USERNAME email) in charge of this driver; picked from a dropdown in Add / Edit Manpower
  { key: "dispatcher", title: "DISPATCHER", pattern: /^dispatcher(\s*email)?$/i },
  // which company the person works for: 2C TRUCKING (blank = 2C) or TALA CARGO SOLUTIONS (TALA logo on the ID)
  { key: "company", title: "COMPANY", pattern: /^company$/i },
  { key: "facebook", title: "FACEBOOK", pattern: /^(facebook|fb)(\s*(link|url|account|profile))?$/i },
  // uploaded signature image (Drive link), printed above the signature line on the back of the ID
  { key: "signature", title: "E-SIGNATURE", pattern: /^e-?\s*signature$|^signature$/i }
];
const MP_COMPANIES = ["2C TRUCKING", "TALA CARGO SOLUTIONS"];
const COMPANY_BRAND_ = {
  "2C TRUCKING": { name: "2C Trucking", label: "2C TRUCKING" },
  "TALA CARGO SOLUTIONS": { name: "TALA Cargo Solutions Inc.", label: "TALA CARGO SOLUTIONS INC." }
};
const MP_IDNO_PATTERN = /^id[\s\-#.]*(no\.?|number|num|#)$|^employee\s*(id|no\.?|number)$/i;

const TRAILER_DRIVER_PATTERN = /trailer\s*driver/i;

// ---------- Employee ID (MANPOWER → "EMPLOYEE ID" / "ID NO." column): 2C-0001, TALA-0001 ... ----------
const EMP_ID_TITLE = "EMPLOYEE ID";
function empIdPrefix_(company) { return /TALA/i.test(str_(company)) ? "TALA-" : "2C-"; }
/** Next free number for this company's prefix, looking at every row (active or not). */
function nextEmployeeId_(data, idIdx, company, taken) {
  const prefix = empIdPrefix_(company);
  let max = 0;
  const scan = function (v) {
    const m = new RegExp("^" + prefix.replace("-", "\\-") + "(\\d+)$", "i").exec(str_(v).trim());
    if (m) max = Math.max(max, Number(m[1]));
  };
  for (let i = 1; i < data.length; i++) scan(data[i][idIdx]);
  (taken || []).forEach(scan);
  return prefix + String(max + 1).padStart(4, "0");
}
/** The MANPOWER column for the Employee ID (0-based), created as "EMPLOYEE ID" if the sheet has none. */
function empIdCol_(sheet, headerRow) {
  const i = headerRow.findIndex(function (h) { return MP_IDNO_PATTERN.test(str_(h)); });
  if (i >= 0) return i;
  return ensureHeaderCol_(sheet, MP_IDNO_PATTERN, EMP_ID_TITLE, COLS.MANPOWER_LIST) - 1;
}

/** HR / Admin: give every active employee without an Employee ID the next number of their company,
 *  longest tenure (earliest hiring date) first. renumber = true re-issues EVERY ID by tenure:
 *  active employees first (0001 = longest serving), then inactive ones, per company. */
function assignEmployeeIds(token, renumber) {
  const s = requireSession_(token, HR_ROLES);
  try {
    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
      let data = readRows_(sheet, Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn()));
      if (data.length < 2) return { success: true, count: 0, message: "No employees yet." };
      const idIdx = empIdCol_(sheet, data[0]);
      data = readRows_(sheet, Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn()));
      const coIdx = data[0].findIndex(function (h) { return MP_DETAIL_COLS[4].pattern.test(str_(h)); });
      const hireIdx = data[0].findIndex(function (h) { return HIRE_DATE_PATTERN.test(str_(h)); });
      const inactive = function (r) { return str_(r[10]).toLowerCase() === "inactive"; };
      const rows = [];
      for (let i = 1; i < data.length; i++) {
        const r = data[i];
        if (!str_(r[0])) continue;
        if (!renumber && (inactive(r) || str_(r[idIdx]))) continue;
        const d = hireIdx >= 0 ? parseSheetDate_(r[hireIdx]) : null;
        rows.push({ i: i, hired: d ? d.getTime() : Infinity, inactive: inactive(r) ? 1 : 0 });
      }
      // longest tenure first; no hiring date = after everyone with one; ties keep the sheet order
      rows.sort(function (a, b) { return (a.inactive - b.inactive) || (a.hired - b.hired) || (a.i - b.i); });
      const made = [];
      if (renumber) {
        const seq = {}, col = data.slice(1).map(function (r) { return [r[idIdx]]; });
        rows.forEach(function (x) {
          const r = data[x.i], prefix = empIdPrefix_(coIdx >= 0 ? r[coIdx] : "");
          seq[prefix] = (seq[prefix] || 0) + 1;
          const id = prefix + String(seq[prefix]).padStart(4, "0"), before = str_(r[idIdx]).trim();
          col[x.i - 1] = [id];
          if (before !== id) made.push({ name: str_(r[0]), before: before, id: id });
        });
        if (col.length) sheet.getRange(2, idIdx + 1, col.length, 1).setValues(col);
      } else {
        rows.forEach(function (x) {
          const r = data[x.i];
          const id = nextEmployeeId_(data, idIdx, coIdx >= 0 ? r[coIdx] : "", made.map(function (m) { return m.id; }));
          sheet.getRange(x.i + 1, idIdx + 1).setValue(id);
          data[x.i][idIdx] = id;
          made.push({ name: str_(r[0]), before: "", id: id });
        });
      }
      SpreadsheetApp.flush();
      made.forEach(function (m) { auditLog_(MANPOWER_LOG_SHEET_NAME, m.name, "EMPLOYEE ID", m.before, m.id, s); });
      if (made.length) invalidateDashboard_(["mplist"]);
      const n = made.length + " employee ID" + (made.length === 1 ? "" : "s");
      if (renumber) return { success: true, count: made.length, message: made.length ? n + " renumbered by tenure. Re-create the ID cards of the people whose number changed." : "The IDs already follow tenure order." };
      return { success: true, count: made.length, message: made.length ? n + " assigned (longest tenure first)." : "Everyone already has an Employee ID." };
    });
  } catch (err) {
    console.error("assignEmployeeIds", err);
    return { success: false, message: err.message };
  }
}

const ACCOUNT_TYPES = ["Admin", "Security", "Operation", "Maintenance", "TALA", "TALA Controller", "Dispatcher", "HR"];
const VISITOR_DECISIONS = ["Approve Entry", "Deny Entry"];

// "Time Out", "Check-out", "Exit", "Logout"… but NOT "On Route" or "Without".
const MANPOWER_EXIT_PATTERN = /\b(exit(ed)?|out|checkout|timeout|logout)\b/i;


// ==========================================
// 0. VERSION
// ==========================================
// MAJOR.MINOR.PATCH — MAJOR: big redesign · MINOR: new features · PATCH: fixes.
// Index.html carries the same number (APP_VERSION near the top of its main script). Change BOTH on every update:
// open pages compare their number with this one and ask people to reload when a newer version is deployed.
const APP_VERSION = "1.12.0";

/** Public (no login): the version this deployment runs. */
function getAppVersion() {
  // where "Update now" sends the browser tab: the portal page that frames this dashboard, or the web app itself
  let exec = "";
  try { exec = ScriptApp.getService().getUrl() || ""; } catch (e) { exec = ""; }
  return { success: true, version: APP_VERSION, checkedAt: Date.now(), portal: PORTAL_SITES.admin.url, exec: exec };
}

// ==========================================
// 1. WEB APP ENTRY
// ==========================================

function doGet(e) {
  // a visitor pass QR code opens  <web app link>?visit=CODE : the guard's check page (no sign-in)
  if (e && e.parameter && e.parameter.visit) return visitPage_(e.parameter.visit);
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("Live Fleet & Manpower Status Dashboard")
    // HtmlService ignores the <meta viewport> inside the file; this is what makes mobile scale correctly.
    .addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // needed for Google Sites embedding
}


// ==========================================
// 2. PRIVATE HELPERS
// ==========================================

function getSpreadsheet_() {
  return SPREADSHEET_ID ? SpreadsheetApp.openById(SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('Sheet "' + name + '" not found.');
  return sheet;
}

/** Reads only the first `numCols` columns up to the last row with data. */
function readRows_(sheet, numCols) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return [];
  return sheet.getRange(1, 1, lastRow, Math.min(numCols, sheet.getMaxColumns())).getValues();
}

/** 1-based column whose row-1 header matches `pattern`, or 0. */
function findHeaderCol_(sheet, pattern) {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return 0;
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  for (let c = 0; c < headers.length; c++) {
    if (pattern.test(str_(headers[c]))) return c + 1;
  }
  return 0;
}

/** Like findHeaderCol_, but adds the header after the last used column when missing. */
function ensureHeaderCol_(sheet, pattern, title, minUsedCols) {
  const existing = findHeaderCol_(sheet, pattern);
  if (existing) return existing;
  const col = Math.max(sheet.getLastColumn(), minUsedCols || 1) + 1; // never lands on a known column
  if (col > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), col - sheet.getMaxColumns());
  sheet.getRange(1, col).setValue(title);
  return col;
}

/** Date cell -> "yyyy-MM-dd" (or "" when blank/unparseable). */
function fmtDate_(v) {
  if (v === "" || v === null || v === undefined) return "";
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return "";
  return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function htmlEsc_(v) {
  return str_(v).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

/** Branded welcome email (2C Trucking colours) with a plain-text fallback. */
function sendWelcomeEmail_(email, password, account, portalUrl) {
  const plain = "Welcome!\n\nYour account has been created for the " + account + " portal.\n\n" +
    "Email: " + email + "\nTemporary password: " + password + "\n\n" +
    "Open your portal: " + portalUrl + "\n\n" +
    "You will be asked to choose your own password the first time you sign in.\n\n2C Trucking Operations";
  const html =
    "<div style='font-family:Arial,Helvetica,sans-serif;max-width:540px;margin:0 auto;border:1px solid #D3D8DF;border-radius:12px;overflow:hidden;background:#ffffff'>" +
      "<div style='background:#15181E;border-bottom:4px solid #D92B26;padding:20px 24px;color:#ffffff'>" +
        "<div style='font-size:12px;letter-spacing:3px;color:#AEB6C2'>2C TRUCKING</div>" +
        "<div style='font-size:22px;font-weight:800;letter-spacing:1px;margin-top:4px'>WELCOME ABOARD</div>" +
      "</div>" +
      "<div style='padding:24px;color:#1B1E24;line-height:1.6'>" +
        "<p style='margin-top:0'>Your account has been created for the <b>" + htmlEsc_(account) + "</b> portal.</p>" +
        "<table style='width:100%;background:#EEF0F3;border-radius:8px;padding:12px;font-size:14px'>" +
          "<tr><td style='color:#6B7280;width:150px'>Email</td><td><b>" + htmlEsc_(email) + "</b></td></tr>" +
          "<tr><td style='color:#6B7280'>Temporary password</td><td><b>" + htmlEsc_(password) + "</b></td></tr>" +
          "<tr><td style='color:#6B7280'>Role</td><td><b>" + htmlEsc_(account) + "</b></td></tr>" +
        "</table>" +
        "<p style='margin:24px 0'><a href='" + htmlEsc_(portalUrl) + "' style='background:#D92B26;color:#ffffff;padding:12px 22px;text-decoration:none;border-radius:6px;font-weight:bold;letter-spacing:1px;display:inline-block'>OPEN " + htmlEsc_(account).toUpperCase() + " PORTAL</a></p>" +
        "<p style='font-size:13px;color:#6B7280'>You will be asked to choose your own password the first time you sign in.<br>" +
        "If the button doesn't work, copy this link: <a href='" + htmlEsc_(portalUrl) + "' style='color:#D92B26'>" + htmlEsc_(portalUrl) + "</a></p>" +
      "</div>" +
    "</div>";
  MailApp.sendEmail({ to: email, subject: "Welcome! Your " + account + " portal account - 2C Trucking", body: plain, htmlBody: html });
}

/** Saves a base64 image to Drive (viewable by link) and returns its URL, or "" on failure. */
function savePhoto_(base64, mime, name, folderId) {
  try {
    mime = str_(mime) || "image/jpeg";
    if (mime.indexOf("image/") !== 0) return "";
    folderId = folderId || PHOTO_FOLDER_ID;
    const blob = Utilities.newBlob(Utilities.base64Decode(base64), mime, name);
    const file = folderId ? DriveApp.getFolderById(folderId).createFile(blob) : DriveApp.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return file.getUrl();
  } catch (err) {
    console.error("savePhoto_", err);
    return "";
  }
}

/** "facebook.com/juan" → "https://facebook.com/juan"; keeps the letter case (links are case-sensitive). */
function normalizeUrl_(v) {
  const t = str_(v).replace(/\s+/g, "");
  if (!t) return "";
  return /^https?:\/\//i.test(t) ? t : "https://" + t.replace(/^\/+/, "");
}

function parseIsoDate_(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str_(v));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/**
 * Sheet date cell -> Date, or null. Text dates are read DAY-first ("05/10/2026 14:30" = 5 Oct),
 * the way they are typed in the Philippines; ISO text ("2026-10-05 14:30") also works.
 */
function parseSheetDate_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = str_(v);
  if (!s) return null;
  let m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(s);
  if (m) {
    let h = Number(m[4] || 0);
    if (m[7]) h = (h % 12) + (/pm/i.test(m[7]) ? 12 : 0);
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), h, Number(m[5] || 0), Number(m[6] || 0));
    return isNaN(d.getTime()) ? null : d;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Sort helper: oldest timestamp first, rows without a timestamp last. */
function byOldest_(a, b) {
  if (a.ts === null || a.ts === undefined) return (b.ts === null || b.ts === undefined) ? 0 : 1;
  if (b.ts === null || b.ts === undefined) return -1;
  return a.ts - b.ts;
}

/** Drive file ID from a Drive URL ("/d/<id>" or "?id=<id>"), or "". */
function driveFileId_(url) {
  const m = /\/d\/([a-zA-Z0-9_-]+)/.exec(str_(url)) || /[?&]id=([a-zA-Z0-9_-]+)/.exec(str_(url));
  return m ? m[1] : "";
}

function hex_(bytes) {
  return bytes.map(function (b) { return ("0" + (b & 0xff).toString(16)).slice(-2); }).join("");
}

function str_(v) {
  return v === null || v === undefined ? "" : String(v).trim();
}

/** Formats a timestamp cell without ever throwing (one bad cell used to blank a whole tab). */
function fmtTs_(v) {
  if (v === "" || v === null || v === undefined) return { text: "", ms: null };
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return { text: String(v), ms: null };
  return {
    text: Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss"),
    ms: d.getTime()
  };
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Server is busy, please try again.");
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ---------- Sessions ----------

function sessionPropKey_(token) {
  return "S_" + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, "sess:" + token, Utilities.Charset.UTF_8)).slice(0, 32);
}
/** Keeps the long-lived copy of a session (without the photo link, to stay small). */
function storeSession_(token, session) {
  try {
    const copy = Object.assign({}, session, { seenAt: Date.now() });
    delete copy.photo;
    PropertiesService.getScriptProperties().setProperty(sessionPropKey_(token), JSON.stringify(copy));
  } catch (err) { console.error("storeSession_", err); }
}
function dropSession_(token) {
  CacheService.getScriptCache().remove("sess_" + token);
  try { PropertiesService.getScriptProperties().deleteProperty(sessionPropKey_(token)); } catch (err) { console.error("dropSession_", err); }
}
/** Removes stored sessions idle for longer than SESSION_IDLE_HOURS (at most once an hour). */
function pruneSessions_() {
  const cache = CacheService.getScriptCache();
  if (cache.get("sess_pruned")) return;
  cache.put("sess_pruned", "1", 3600);
  try {
    const props = PropertiesService.getScriptProperties(), all = props.getProperties(), limit = Date.now() - SESSION_IDLE_HOURS * 3600e3;
    Object.keys(all).forEach(function (k) {
      if (k.indexOf("S_") !== 0) return;
      let seen = 0;
      try { seen = Number(JSON.parse(all[k]).seenAt) || 0; } catch (e) { seen = 0; }
      if (seen < limit) props.deleteProperty(k);
    });
  } catch (err) { console.error("pruneSessions_", err); }
}
/** When this email's sessions were last revoked (ms), or 0. Kept in Script Properties so it outlives the cache. */
function revokedAt_(email) {
  email = str_(email).toLowerCase();
  const cache = CacheService.getScriptCache(), hit = cache.get("revoked_" + email);
  if (hit !== null) return Number(hit) || 0;
  let at = 0;
  try { at = Number((JSON.parse(PropertiesService.getScriptProperties().getProperty("REVOKED") || "{}"))[email]) || 0; } catch (e) { at = 0; }
  cache.put("revoked_" + email, String(at), 600);
  return at;
}

function createSession_(user) {
  const token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
  const session = Object.assign({ renewedAt: Date.now(), createdAt: Date.now() }, user);
  CacheService.getScriptCache().put("sess_" + token, JSON.stringify(session), SESSION_SECONDS);
  storeSession_(token, session);
  pruneSessions_();
  return token;
}

/**
 * Throws SESSION_EXPIRED (caught by the browser, which logs out) or "Not authorized."
 * `allowedRoles` defaults to ADMIN_ROLES, so every action stays admin-only unless the
 * function passes DASHBOARD_ROLES / TALA_ROLES (the few things TALA accounts may do).
 */
function requireSession_(token, allowedRoles, allowMustChange) {
  if (!token) throw new Error("SESSION_EXPIRED");
  const cache = CacheService.getScriptCache();
  let raw = cache.get("sess_" + token);
  if (!raw) {
    // the cache forgot it (6 hours at most): the stored copy keeps the login for SESSION_IDLE_HOURS
    let kept = null;
    try { kept = JSON.parse(PropertiesService.getScriptProperties().getProperty(sessionPropKey_(token)) || "null"); } catch (e) { kept = null; }
    if (!kept || !(Date.now() - (Number(kept.seenAt) || 0) < SESSION_IDLE_HOURS * 3600e3)) {
      if (kept) dropSession_(token);
      throw new Error("SESSION_EXPIRED");
    }
    kept.renewedAt = 0;              // forces the account re-check below (role, password, removed user)
    raw = JSON.stringify(kept);
  }
  const session = JSON.parse(raw);
  if (DASHBOARD_ROLES.indexOf(str_(session.account).toLowerCase()) === -1) {
    throw new Error("SESSION_EXPIRED");
  }
  // Users tab: removing a user, changing their role or resetting their password signs them out at once.
  const revokedAt = revokedAt_(session.email);
  if (revokedAt && (session.createdAt || 0) < revokedAt) {
    dropSession_(token);
    throw new Error("SESSION_EXPIRED");
  }
  if ((allowedRoles || ADMIN_ROLES).indexOf(str_(session.account).toLowerCase()) === -1) {
    throw new Error("Not authorized.");
  }
  // first login / after an admin reset: nothing works until a new password is chosen
  if (session.mustChange && !allowMustChange) throw new Error("PASSWORD_CHANGE_REQUIRED");
  // Sliding expiry, but only rewrite the cache entry every SESSION_RENEW_MS (not on every 10s poll).
  // At each renewal the USERNAME row is re-checked: a removed account, a changed role or a
  // changed password (e.g. after "Forgot Password") ends the session.
  if (!session.renewedAt || Date.now() - session.renewedAt > SESSION_RENEW_MS) {
    const found = findUserRow_(getSheet_(getSpreadsheet_(), USERS_SHEET_NAME), str_(session.email).toLowerCase());
    const fresh = found ? sessionUser_(found.row) : null;
    if (!fresh || fresh.account.toLowerCase() !== str_(session.account).toLowerCase() ||
        str_(fresh.type).toLowerCase() !== str_(session.type || session.account).toLowerCase() ||
        (session.pw && session.pw !== passwordFingerprint_(found.row[1]))) {
      dropSession_(token);
      throw new Error("SESSION_EXPIRED");
    }
    session.renewedAt = Date.now();
    session.type = fresh.type; session.tabs = fresh.tabs;
    if (!session.photo) session.photo = str_(found.row[6]);   // the stored copy has no photo link
    cache.put("sess_" + token, JSON.stringify(session), SESSION_SECONDS);
    storeSession_(token, session);
  }
  return session;
}

/** Short hash of the stored password cell, so a password change can end old sessions. */
function passwordFingerprint_(stored) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, "fp:" + str_(stored), Utilities.Charset.UTF_8)).slice(0, 16);
}

// ---------- Shared dashboard cache ----------
// The packed dashboard is split over several cache keys (100 KB limit per key). Every write bumps
// "dash_gen"; a cached copy is only used when it was built under the current generation, so a
// refresh that started before a save can never put the old data back.

const DASH_CHUNK = 90000, DASH_MAX_CHUNKS = 9;

// Sheets that change rarely are read at most once per this many seconds (shared by everyone) instead of on
// every refresh. Saves made from this dashboard clear the matching section at once; edits typed straight
// into these sheets (or made by other apps) show within this time.
const STATIC_SECTIONS = { assign: 120, mplist: 120, plates: 120, tank: 60, fuel: 60, users: 120, tala: 300 };

/**
 * After a save. `sections` = the STATIC_SECTIONS whose sheets changed ([] = only live sheets such as
 * STATUS / EmployeeLog / VISITOR STATUS changed); omitted = everything.
 */
function invalidateDashboard_(sections) {
  const cache = CacheService.getScriptCache();
  const put = { dash_gen: Utilities.getUuid() };
  (sections === undefined ? Object.keys(STATIC_SECTIONS) : sections).forEach(function (s) { put["gen_" + s] = Utilities.getUuid(); });
  cache.putAll(put, SESSION_SECONDS);
  cache.remove("dash_meta");
}

/** Reads a rarely-changing section through the shared cache (gzip, split over several keys). */
function staticCache_() {
  const cache = CacheService.getScriptCache();
  const gens = cache.getAll(Object.keys(STATIC_SECTIONS).map(function (s) { return "gen_" + s; }));
  return function (name, fn) {
    const key = "sec_" + name + "_" + (gens["gen_" + name] || "0");
    try {
      const n = Number(cache.get(key) || 0);
      if (n > 0) {
        const keys = [];
        for (let i = 0; i < n; i++) keys.push(key + "_" + i);
        const parts = cache.getAll(keys);
        if (keys.every(function (k) { return parts[k]; })) {
          const packed = keys.map(function (k) { return parts[k]; }).join("");
          return JSON.parse(Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(packed), "application/x-gzip")).getDataAsString());
        }
      }
    } catch (err) { console.error("static cache read " + name, err); }
    const value = fn();
    try {
      const packed = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(value), "application/json")).getBytes());
      const n = Math.ceil(packed.length / DASH_CHUNK);
      if (n <= 20) {
        const entries = {};
        for (let i = 0; i < n; i++) entries[key + "_" + i] = packed.slice(i * DASH_CHUNK, (i + 1) * DASH_CHUNK);
        cache.putAll(entries, STATIC_SECTIONS[name] + 10);
        cache.put(key, String(n), STATIC_SECTIONS[name]);
      }
    } catch (err) { console.error("static cache write " + name, err); }
    return value;
  };
}

// ---------- Passwords ----------

function hashPassword_(password, salt) {
  salt = salt || Utilities.getUuid();
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + password, Utilities.Charset.UTF_8);
  return "sha256$" + salt + "$" + hex_(bytes);
}

function checkPassword_(stored, password) {
  stored = str_(stored);
  if (stored.indexOf("sha256$") === 0) {
    return hashPassword_(password, stored.split("$")[1]) === stored;
  }
  return stored !== "" && stored === password;
}

function passwordForStorage_(password) {
  return HASH_PASSWORDS ? hashPassword_(password) : password;
}

// USERNAME → "MUST CHANGE PASSWORD" column (added when first needed): YES = the user must pick a new
// password at the next dashboard login (new accounts and admin password resets).
const MUST_CHANGE_TITLE = "MUST CHANGE PASSWORD";
const MUST_CHANGE_PATTERN = /^must\s*change(\s*password)?$/i;
function mustChangeCol_(sheet, create) {
  const lastCol = sheet.getLastColumn();
  if (lastCol >= 1) {
    const head = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const i = head.findIndex(function (h) { return MUST_CHANGE_PATTERN.test(str_(h)); });
    if (i >= 0) return i + 1;
  }
  return create ? ensureHeaderCol_(sheet, MUST_CHANGE_PATTERN, MUST_CHANGE_TITLE, COLS.USERS) : -1;
}
function setMustChange_(sheet, rowNumber, on) {
  const col = mustChangeCol_(sheet, on);
  if (col > 0) sheet.getRange(rowNumber, col).setValue(on ? "YES" : "");
}
function mustChangeOf_(sheet, rowNumber) {
  const col = mustChangeCol_(sheet, false);
  return col > 0 && /^(yes|true|y|1)$/i.test(str_(sheet.getRange(rowNumber, col).getValue()));
}

function findUserRow_(sheet, emailLower) {
  const data = readRows_(sheet, COLS.USERS);
  for (let i = 1; i < data.length; i++) {
    if (str_(data[i][0]).toLowerCase() === emailLower) return { rowNumber: i + 1, row: data[i] };
  }
  return null;
}


// ==========================================
// 2b. USER TYPES (built-in + the ones an Admin adds on the Users tab)
// ==========================================
// A custom type has a name, a built-in type it works like ("base": that decides what its users may do)
// and the list of screens they see. Kept in Script Properties (USER_TYPES). The name is what is
// written in the USERNAME sheet, column C.
const USER_TYPES_PROP = "USER_TYPES";
const MAX_USER_TYPES = 20;

function customUserTypes_() {
  try {
    const list = JSON.parse(PropertiesService.getScriptProperties().getProperty(USER_TYPES_PROP) || "[]");
    return Array.isArray(list) ? list.filter(function (t) { return t && t.name && t.base; }) : [];
  } catch (e) { return []; }
}

/** { name, base (lower case built-in type), baseLabel, tabs (custom only), custom } or null for an unknown type. */
function resolveType_(name) {
  const n = str_(name).toLowerCase();
  if (!n) return null;
  const builtIn = ACCOUNT_TYPES.filter(function (a) { return a.toLowerCase() === n; })[0];
  if (builtIn) return { name: builtIn, base: n, baseLabel: builtIn, tabs: null, custom: false };
  const t = customUserTypes_().filter(function (x) { return str_(x.name).toLowerCase() === n; })[0];
  if (!t) return null;
  const baseLabel = ACCOUNT_TYPES.filter(function (a) { return a.toLowerCase() === str_(t.base).toLowerCase(); })[0];
  if (!baseLabel) return null;
  return { name: str_(t.name), base: baseLabel.toLowerCase(), baseLabel: baseLabel, tabs: Array.isArray(t.tabs) ? t.tabs : [], custom: true };
}
function isAdminType_(name) { const t = resolveType_(name); return !!t && t.base === "admin"; }

/** What a session holds about the user of a USERNAME row; null when the type has no access to this dashboard. */
function sessionUser_(row) {
  const t = resolveType_(row[2]);
  if (!t || DASHBOARD_ROLES.indexOf(t.base) === -1) return null;
  return { email: str_(row[0]), account: t.custom ? t.baseLabel : str_(row[2]), type: t.custom ? t.name : str_(row[2]),
           tabs: t.custom ? t.tabs : null, nickname: str_(row[5]), photo: str_(row[6]) };
}

/** Users tab: the custom types, and how many users have each. */
function userTypeList_() {
  const counts = {};
  readRows_(getSheet_(getSpreadsheet_(), USERS_SHEET_NAME), COLS.USERS).slice(1).forEach(function (r) {
    if (str_(r[0])) { const k = str_(r[2]).toLowerCase(); counts[k] = (counts[k] || 0) + 1; }
  });
  return customUserTypes_().map(function (t) {
    const r = resolveType_(t.name);
    return r ? { name: r.name, base: r.baseLabel, tabs: r.tabs, users: counts[r.name.toLowerCase()] || 0 } : null;
  }).filter(Boolean);
}

/** Admin: add a user type, or change the access of one (payload.original = its name). */
function saveUserType(token, payload) {
  const s = requireSession_(token, ADMIN_ROLES);
  try {
    payload = payload || {};
    const original = str_(payload.original);
    const name = original || str_(payload.name).replace(/\s+/g, " ");
    if (!/^[A-Za-z0-9][A-Za-z0-9 &-]{1,29}$/.test(name)) return { success: false, message: "The name must be 2 to 30 letters, numbers or spaces." };
    const baseIn = str_(payload.base).toLowerCase();
    const base = ACCOUNT_TYPES.filter(function (a) { return a.toLowerCase() === baseIn; })[0];
    if (!base || DASHBOARD_ROLES.indexOf(baseIn) === -1) return { success: false, message: "Choose which account type it works like." };
    const tabs = (Array.isArray(payload.tabs) ? payload.tabs : []).map(str_)
      .filter(function (t, i, a) { return /^[a-z][a-z-]{1,24}$/.test(t) && a.indexOf(t) === i; }).slice(0, 40);
    if (!tabs.length) return { success: false, message: "Tick at least one screen." };
    return withLock_(function () {
      const list = customUserTypes_();
      const at = list.findIndex(function (t) { return str_(t.name).toLowerCase() === name.toLowerCase(); });
      let before = "";
      if (original) {
        if (at < 0) return { success: false, message: "That user type no longer exists. Please reload." };
        before = list[at].base + ": " + (list[at].tabs || []).join(", ");
        list[at] = { name: list[at].name, base: base, tabs: tabs };
      } else {
        if (ACCOUNT_TYPES.some(function (a) { return a.toLowerCase() === name.toLowerCase(); }) || at >= 0)
          return { success: false, message: "There is already a user type named " + name + "." };
        if (list.length >= MAX_USER_TYPES) return { success: false, message: "You can have up to " + MAX_USER_TYPES + " added user types." };
        list.push({ name: name, base: base, tabs: tabs });
      }
      PropertiesService.getScriptProperties().setProperty(USER_TYPES_PROP, JSON.stringify(list));
      if (original) {   // its users sign in again, so the new access applies at once
        readRows_(getSheet_(getSpreadsheet_(), USERS_SHEET_NAME), COLS.USERS).slice(1).forEach(function (r) {
          if (str_(r[0]) && str_(r[2]).toLowerCase() === name.toLowerCase() && str_(r[0]).toLowerCase() !== str_(s.email).toLowerCase()) revokeUserSessions_(r[0]);
        });
      }
      auditLog_(USER_LOG_SHEET_NAME, "USER TYPE " + name, original ? "TYPE CHANGED" : "TYPE ADDED", before, base + ": " + tabs.join(", "), s);
      invalidateDashboard_(["users"]);
      return { success: true, message: name + (original ? " updated." : " added. You can now pick it when adding or editing a user."), types: userTypeList_() };
    });
  } catch (err) {
    console.error("saveUserType", err);
    return { success: false, message: err.message };
  }
}

/** Admin: remove an added user type (only when no user has it). */
function deleteUserType(token, name) {
  const s = requireSession_(token, ADMIN_ROLES);
  try {
    name = str_(name);
    return withLock_(function () {
      const list = customUserTypes_();
      const at = list.findIndex(function (t) { return str_(t.name).toLowerCase() === name.toLowerCase(); });
      if (at < 0) return { success: false, message: "That user type no longer exists. Please reload." };
      const used = userTypeList_().filter(function (t) { return t.name.toLowerCase() === name.toLowerCase(); })[0];
      if (used && used.users) return { success: false, message: used.users + " user" + (used.users === 1 ? " has" : "s have") + " this type. Give them another type first." };
      const gone = list.splice(at, 1)[0];
      PropertiesService.getScriptProperties().setProperty(USER_TYPES_PROP, JSON.stringify(list));
      auditLog_(USER_LOG_SHEET_NAME, "USER TYPE " + gone.name, "TYPE REMOVED", gone.base + ": " + (gone.tabs || []).join(", "), "", s);
      return { success: true, message: gone.name + " removed.", types: userTypeList_() };
    });
  } catch (err) {
    console.error("deleteUserType", err);
    return { success: false, message: err.message };
  }
}

// ==========================================
// 3. AUTHENTICATION (public — no token needed)
// ==========================================

function verifyLogin(email, password) {
  try {
    email = str_(email).toLowerCase();
    password = str_(password);
    if (!email || !password) return { success: false, message: "Email and password are required." };

    const cache = CacheService.getScriptCache();
    const failKey = "loginfail_" + email;
    const fails = Number(cache.get(failKey) || 0);
    if (fails >= MAX_LOGIN_ATTEMPTS) {
      return { success: false, message: "Too many failed attempts. Try again in 15 minutes." };
    }

    const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
    const found = findUserRow_(sheet, email);

    if (!found || !checkPassword_(found.row[1], password)) {
      cache.put(failKey, String(fails + 1), LOGIN_LOCK_SECONDS);
      const left = MAX_LOGIN_ATTEMPTS - (fails + 1);
      return { success: false, message: left > 0
        ? "Incorrect email or password. " + left + " attempt" + (left === 1 ? "" : "s") + " left before a 15-minute lock."
        : "Too many failed attempts. This account is locked for 15 minutes." };
    }

    const user = sessionUser_(found.row);
    if (!user) {
      return { success: false, message: "Your account type (" + (str_(found.row[2]) || "none") + ") does not have access to this dashboard." };
    }

    let storedPw = found.row[1];
    if (HASH_PASSWORDS && str_(storedPw).indexOf("sha256$") !== 0) {
      storedPw = hashPassword_(password);
      sheet.getRange(found.rowNumber, 2).setValue(storedPw); // upgrade legacy plain text
    }

    cache.remove(failKey);
    const mustChange = mustChangeOf_(sheet, found.rowNumber);
    const token = createSession_(Object.assign({ pw: passwordFingerprint_(storedPw), mustChange: mustChange }, user));
    return Object.assign({ success: true, token: token, mustChange: mustChange }, user);
  } catch (err) {
    console.error("verifyLogin", err);
    return { success: false, message: "Server error during login: " + err.message };
  }
}

/** Used on page load to restore a saved session. */
function validateSession(token) {
  try {
    const s = requireSession_(token, DASHBOARD_ROLES, true);
    return { success: true, email: s.email, account: s.account, type: s.type || s.account, tabs: s.tabs || null, nickname: s.nickname, photo: s.photo, mustChange: !!s.mustChange };
  } catch (err) {
    return { success: false };
  }
}

/**
 * Any dashboard user: change your own password (required after first login / an admin reset).
 * Returns a new session token (the old one ends, as do other open sessions of this user).
 */
function changeOwnPassword(token, currentPassword, newPassword) {
  const s = requireSession_(token, DASHBOARD_ROLES, true);
  try {
    currentPassword = str_(currentPassword); newPassword = str_(newPassword);
    if (newPassword.length < MIN_PASSWORD_LENGTH) return { success: false, message: "The new password must be at least " + MIN_PASSWORD_LENGTH + " characters." };
    if (newPassword === currentPassword) return { success: false, message: "Choose a password different from the current one." };
    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
      const email = str_(s.email).toLowerCase();
      const found = findUserRow_(sheet, email);
      if (!found) return { success: false, message: "Account not found." };
      if (!checkPassword_(found.row[1], currentPassword)) return { success: false, message: "The current password is not correct." };
      const stored = passwordForStorage_(newPassword);
      sheet.getRange(found.rowNumber, 2).setValue(stored);
      setMustChange_(sheet, found.rowNumber, false);
      SpreadsheetApp.flush();
      revokeUserSessions_(email);                         // other devices sign in again with the new password
      auditLog_(USER_LOG_SHEET_NAME, email, "CHANGED OWN PASSWORD", "", "", s);
      const cache = CacheService.getScriptCache();
      dropSession_(token);
      const user = sessionUser_(found.row);
      if (!user) return { success: false, message: "Your account type no longer has access to this dashboard." };
      const newToken = createSession_(Object.assign({ pw: passwordFingerprint_(stored), mustChange: false }, user));
      return Object.assign({ success: true, token: newToken, message: "Password changed." }, user);
    });
  } catch (err) {
    console.error("changeOwnPassword", err);
    return { success: false, message: "Error changing password: " + err.message };
  }
}

function logoutSession(token) {
  if (token) dropSession_(token);
  return { success: true };
}

function requestPasswordResetOTP(email) {
  try {
    email = str_(email).toLowerCase();
    if (!email || !isValidEmail_(email)) return { success: false, message: "Please provide a valid email address." };

    const cache = CacheService.getScriptCache();
    if (cache.get("otpcool_" + email)) {
      return { success: false, message: "An OTP was just sent. Please wait a minute before requesting another." };
    }
    const hourKey = "otphour_" + Math.floor(Date.now() / 3600000);
    const sentThisHour = Number(cache.get(hourKey) || 0);
    if (sentThisHour >= OTP_MAX_PER_HOUR) {
      return { success: false, message: "Too many reset requests right now. Please try again later." };
    }
    cache.put("otpcool_" + email, "1", OTP_COOLDOWN_SECONDS);

    // Same answer whether or not the email exists, so this form can't be used to discover accounts.
    const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
    if (!findUserRow_(sheet, email)) return { success: true };
    cache.put(hourKey, String(sentThisHour + 1), 3600);

    // 6 digits from a UUID (crypto-random) instead of Math.random()
    const rnd = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid());
    const n = ((rnd[0] & 0xff) * 16777216 + (rnd[1] & 0xff) * 65536 + (rnd[2] & 0xff) * 256 + (rnd[3] & 0xff)) % 900000;
    const otp = String(100000 + n);
    const props = PropertiesService.getScriptProperties();
    props.setProperties({
      ["OTP_" + email]: otp,
      ["OTP_EXP_" + email]: String(Date.now() + 10 * 60 * 1000),
      ["OTP_TRIES_" + email]: "0"
    });

    MailApp.sendEmail({
      to: email,
      subject: "Password Reset OTP - Operations Dashboard",
      body: "Hello,\n\nYour One-Time Password (OTP) to reset your dashboard account password is: " + otp +
            "\n\nThis code is valid for 10 minutes. If you did not request this, you can ignore this email." +
            "\n\nRegards,\nOperations Dashboard Team"
    });
    return { success: true };
  } catch (err) {
    console.error("requestPasswordResetOTP", err);
    return { success: false, message: "Failed to send OTP email: " + err.message };
  }
}

function verifyOtpAndResetPassword(email, otpCode, newPassword) {
  try {
    email = str_(email).toLowerCase();
    otpCode = str_(otpCode);
    newPassword = str_(newPassword);
    if (!email || !otpCode || !newPassword) return { success: false, message: "All fields are required." };
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return { success: false, message: "Password must be at least " + MIN_PASSWORD_LENGTH + " characters." };
    }

    const props = PropertiesService.getScriptProperties();
    const clearOtp = function () {
      ["OTP_", "OTP_EXP_", "OTP_TRIES_"].forEach(function (k) { props.deleteProperty(k + email); });
    };

    // The whole check runs under the lock: parallel guesses can't all read "0 tries" at once.
    return withLock_(function () {
      const storedOtp = props.getProperty("OTP_" + email);
      const storedExpiry = Number(props.getProperty("OTP_EXP_" + email) || 0);
      if (!storedOtp || Date.now() > storedExpiry) {
        clearOtp();
        return { success: false, message: "OTP has expired or is invalid. Please request a new one." };
      }

      const tries = Number(props.getProperty("OTP_TRIES_" + email) || 0);
      if (storedOtp !== otpCode) {
        if (tries + 1 >= MAX_OTP_ATTEMPTS) {
          clearOtp();
          return { success: false, message: "Too many incorrect attempts. Please request a new OTP." };
        }
        props.setProperty("OTP_TRIES_" + email, String(tries + 1));
        return { success: false, message: "Invalid OTP code entered." };
      }

      const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
      const found = findUserRow_(sheet, email);
      if (!found) return { success: false, message: "Account no longer exists." };
      sheet.getRange(found.rowNumber, 2).setValue(passwordForStorage_(newPassword));
      setMustChange_(sheet, found.rowNumber, false);   // they chose this password themselves
      clearOtp();
      CacheService.getScriptCache().remove("loginfail_" + email);
      return { success: true };
    });
  } catch (err) {
    console.error("verifyOtpAndResetPassword", err);
    return { success: false, message: "Error resetting password: " + err.message };
  }
}


// ==========================================
// 4. DASHBOARD DATA (one call per refresh)
// ==========================================

/**
 * Returns { unchanged: true, version } when the browser already has the current data,
 * otherwise the full payload plus its version. Results are shared between all open tabs
 * for DASH_CACHE_SECONDS, so concurrent admins don't each re-read every sheet.
 */
function getDashboardData(token, knownVersion) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    const payload = dashboardPayload_(knownVersion);
    if (ADMIN_ROLES.indexOf(str_(s.account).toLowerCase()) === -1 && !payload.unchanged) {
      return JSON.stringify(limitedPayload_(payload, str_(s.account).toLowerCase(), str_(s.email).toLowerCase()));
    }
    return JSON.stringify(payload);
  } catch (err) {
    console.error("getDashboardData", err);
    return JSON.stringify({ fatal: "Server error while loading the dashboard: " + err.message });
  }
}

function dashboardPayload_(knownVersion) {
  const cache = CacheService.getScriptCache();

  const head = cache.getAll(["dash_meta", "dash_gen"]);
  const gen = head.dash_gen || "";
  let meta = null;
  try { meta = head.dash_meta ? JSON.parse(head.dash_meta) : null; } catch (e) { meta = null; }
  if (meta && meta.gen === gen) {
    if (meta.ver === knownVersion) return { unchanged: true, version: knownVersion };
    try {
      const keys = [];
      for (let i = 0; i < meta.n; i++) keys.push("dash_c" + i);
      const parts = cache.getAll(keys);
      if (keys.every(function (k) { return parts[k]; })) {
        const packed = keys.map(function (k) { return parts[k]; }).join("");
        const json = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(packed), "application/x-gzip")).getDataAsString();
        return Object.assign(JSON.parse(json), { version: meta.ver });
      }
    } catch (err) {
      console.error("dashboard cache decode", err); // fall through and rebuild
    }
  }

  const payload = buildDashboardData_();
  const json = JSON.stringify(payload);
  const version = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8));

  if (!payload.errors.length) {
    const packed = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(json, "application/json")).getBytes());
    const n = Math.ceil(packed.length / DASH_CHUNK);
    if (n <= DASH_MAX_CHUNKS) {
      const entries = {};
      for (let i = 0; i < n; i++) entries["dash_c" + i] = packed.slice(i * DASH_CHUNK, (i + 1) * DASH_CHUNK);
      cache.putAll(entries, DASH_CACHE_SECONDS + 5);
      // tagged with the generation read BEFORE building: a save made meanwhile makes this copy unusable
      cache.put("dash_meta", JSON.stringify({ ver: version, n: n, gen: gen }), DASH_CACHE_SECONDS);
    }
  }

  if (version === knownVersion) return { unchanged: true, version: version };
  return Object.assign(payload, { version: version });
}

/**
 * What a non-admin account receives: Fleet Status in full, plus only the totals and fuel figures
 * the Analytics charts need — no manpower names, contacts, photos or editable fuel rows.
 * MAINTENANCE also gets the Fleet list (PLATE sheet) and truck driver history, view only.
 */
/** DISPATCHER accounts (email + nickname), for the Dispatcher dropdown in Add / Edit Manpower. */
function readDispatchers_(ss) {
  return readRows_(getSheet_(ss, USERS_SHEET_NAME), COLS.USERS).slice(1)
    .filter(function (r) { return str_(r[0]) && str_(r[2]).toLowerCase() === "dispatcher"; })
    .map(function (r) { return { email: str_(r[0]).toLowerCase(), nickname: str_(r[5]) }; });
}

function limitedPayload_(p, role, email) {
  const fuel = p.fuel || {};
  const tank = fuel.tank || {};
  const positions = {};
  (p.manpowerList || []).forEach(function (m) {
    const k = str_(m.colB).toUpperCase() || "UNASSIGNED";
    positions[k] = (positions[k] || 0) + 1;
  });
  const deptField = (p.manpowerFormFields || []).filter(function (f) { return /^dep(artmen)?t\.?$/i.test(str_(f.label)); })[0];
  const departments = {};
  (p.manpowerList || []).forEach(function (m) {
    const k = (deptField && m.values ? str_(m.values[deptField.col - 1]).toUpperCase() : "") || "NO DEPARTMENT";
    departments[k] = (departments[k] || 0) + 1;
  });
  const out = {
    version: p.version,
    limited: true,
    fleet: p.fleet,
    fuel: {
      rows: (fuel.rows || []).map(function (r) {
        return { ts: r.ts, plate: r.plate, plateKey: r.plateKey, liters: r.liters, distance: r.distance,
                 kmPerLiter: r.kmPerLiter, tankAfter: r.tankAfter, cells: [] };
      }),
      cols: { date: -1 }, minKmPerLiter: fuel.minKmPerLiter, totalRows: fuel.totalRows,
      tank: { enabled: tank.enabled, balance: tank.balance, lowLiters: tank.lowLiters, startTs: tank.startTs,
              refills: (tank.refills || []).map(function (r) { return { ts: r.ts, date: r.date, liters: r.liters, balanceAfter: r.balanceAfter }; }) }
    },
    counts: {
      plates: (p.plates || []).length,
      manpowerList: (p.manpowerList || []).length,
      manpowerInside: ((p.manpower || {}).latestStatus || []).length,
      activeVisitors: ((p.visitors || {}).activeVisitors || []).length,
      positions: positions,
      departments: departments,
      // Analytics → Driver Movement: every truck with its year model and assigned driver
      roster: (p.plates || []).map(function (t) { return { plate: t.plate, yearModel: t.yearModel, driver: t.assignedDriver }; })
    },
    errors: (p.errors || []).filter(function (e) { return /^(Fleet Status|Fuel|Fleet List|Truck Assignment)/.test(e); })
  };
  if (role === "hr") {
    // Manpower Garage Status + Manpower List + Users + Fuel
    return {
      version: p.version, limited: true,
      manpower: p.manpower, manpowerList: p.manpowerList, manpowerHeaders: p.manpowerHeaders, manpowerFormFields: p.manpowerFormFields,
      dispatchers: p.dispatchers, assignHistory: p.assignHistory, fuel: p.fuel,   // full fuel data: HR has the Fuel tab
      errors: (p.errors || []).filter(function (e) { return /^(Manpower|Users|Fuel)/.test(e); })
    };
  }
  if (TALA_VIEW_ROLES.indexOf(role) !== -1) out.talaContainers = p.talaContainers;   // TALA available containers panel
  if (role === "operation" || role === "dispatcher" || role === "tala controller") {   // Fleet Status only: no analytics figures
    delete out.fuel;
    delete out.counts;
  }
  if (role === "dispatcher") {
    // the drivers this dispatcher handles (MANPOWER → DISPATCHER column) and their trucks
    out.myDrivers = (p.manpowerList || []).filter(function (m) { return m.dispatcher && m.dispatcher === email; })
      .map(function (m) { return str_(m.colA).toUpperCase(); });
  }
  if (role === "maintenance") {
    out.fuel = p.fuel;                 // Fuel tab (full rows, so entries can be edited)
    out.assignments = p.assignments;   // Truck Assignment tab
    out.dispatchers = p.dispatchers;   // its DISPATCHER dropdown
    out.plates = p.plates;
    out.plateHeaders = p.plateHeaders;
    out.assignHistory = p.assignHistory;
  }
  return out;
}

function buildDashboardData_() {
  const ss = getSpreadsheet_();
  const errors = [];
  const section = function (label, fn, fallback) {
    try {
      return fn();
    } catch (err) {
      console.error(label, err);
      errors.push(label + ": " + err.message);
      return fallback;
    }
  };

  const cached = staticCache_();
  const assignLog = section("Truck Assignment", function () { return cached("assign", function () { return readAssignmentLog_(ss); }); }, { current: [], history: [] });
  const assignments = assignLog.current;
  const manpowerList = section("Manpower List", function () { return cached("mplist", function () { return readManpowerList_(ss); }); }, { headers: [], list: [], formFields: [] });
  const dispatchers = section("Users", function () { return cached("users", function () { return readDispatchers_(ss); }); }, []);
  const talaContainers = section("TALA Containers", function () { return cached("tala", function () { return readTalaContainers_(ss); }); }, null);
  const fleet = section("Fleet Status", function () { return readFleet_(ss); }, { active: [], allLogs: [], latestByPlate: {} });
  const manpower = section("Manpower Garage", function () { return readManpowerLog_(ss); }, { latestStatus: [], allLogs: [] });
  const plates = section("Fleet List", function () { return cached("plates", function () { return readPlates_(ss); }); }, { headers: [], list: [] });
  const tankRefills = section("Fuel Tank", function () { return cached("tank", function () { return readTankRefills_(ss); }); }, []);
  // the fuel section includes the tank balance, so a tank change refreshes it too (see invalidateDashboard_ calls)
  const fuel = section("Fuel", function () { return cached("fuel", function () { return readFuel_(ss, tankRefills); }); }, { headers: [], rows: [], cols: {}, totalRows: 0, minKmPerLiter: MIN_KM_PER_LITER, tank: tankSummary_(tankRefills, []) });
  try { fuel.anomalies = fuelAnomalies_(fuel, alertSettings_(), Date.now() - 30 * 864e5, tankCapacities_(plates)).slice(0, 100); }   // Fuel tab: unusual refuels, last 30 days
  catch (e) { console.error("fuel anomalies", e); fuel.anomalies = []; }

  // Trailer drivers: unit = their TRUCK ASSIGN plate (else the last STATUS row naming them),
  // key status = that unit's latest STATUS row.
  const latestByPlate = fleet.latestByPlate || {};
  delete fleet.latestByPlate; // internal only — not sent to the browser
  // same truck even when typed "NIO 4563" in one sheet and "NIO-4563" in another
  const latestByKey = {};
  Object.keys(latestByPlate).forEach(function (p) { latestByKey[plateKey_(p)] = latestByPlate[p]; });

  // Fleet List: each PLATE row gets its latest STATUS row and its assigned driver.
  const driverByPlate = {};
  assignments.forEach(function (a) { driverByPlate[plateKey_(a.plateNumber)] = a.driverName; });
  plates.list.forEach(function (p) {
    p.latest = latestByPlate[p.plate] || latestByKey[plateKey_(p.plate)] || null;
    p.assignedDriver = driverByPlate[plateKey_(p.plate)] || "";
  });
  const plateByDriver = {};
  Object.keys(latestByPlate).forEach(function (p) {
    const it = latestByPlate[p];
    if (it.driver) plateByDriver[it.driver.toLowerCase()] = it.plate;
  });
  assignments.forEach(function (a) { plateByDriver[a.driverName.toLowerCase()] = a.plateNumber; });
  const positionByName = {}, dispatcherByName = {};
  manpowerList.list.forEach(function (m) { positionByName[m.colA.toLowerCase()] = m.colB; dispatcherByName[m.colA.toLowerCase().replace(/\s+/g, " ")] = m.dispatcher || ""; });
  // Truck Assignment → DISPATCHER column (from the driver's MANPOWER row)
  assignments.forEach(function (a) { a.dispatcher = dispatcherByName[str_(a.driverName).toLowerCase().replace(/\s+/g, " ")] || ""; });

  // Fleet Status: driver under each plate (STATUS driver, else the TRUCK ASSIGN driver) and whether that
  // driver is inside the yard right now (latest EmployeeLog entry is not an exit). null = no log for the name.
  const latestByName = manpower.latestByName || {};
  delete manpower.latestByName;   // internal only
  const lastLog = function (name) { return latestByName[str_(name).toLowerCase()] || null; };
  // v1.10.0: the driver shown for a truck is the one assigned to it NOW (Truck Assignment), not the last
  // driver who brought it through the gate. Removing the assignment, or marking the driver Inactive on
  // the Manpower List, clears the name. The gate's driver stays in the truck's history (gateDriver).
  const activeName = {};   // the Manpower List holds active employees only
  manpowerList.list.forEach(function (m) { activeName[nameKey_(m.colA)] = true; });
  const knowActive = manpowerList.list.length > 0;
  (fleet.active || []).forEach(function (it) {
    let assigned = driverByPlate[plateKey_(it.plate)] || "";
    if (assigned && knowActive && !activeName[nameKey_(assigned)]) assigned = "";   // resigned / inactive
    it.gateDriver = it.driver || "";
    it.assignedDriver = assigned;
    it.driver = assigned;
    const log = lastLog(it.assignedDriver);
    it.driverInside = log ? !MANPOWER_EXIT_PATTERN.test(log.actionStatus) : null;
    it.driverSince = log ? log.ts : null;
  });

  // An employee marked Inactive on the Manpower List is not counted as inside the yard, even when the gate
  // never logged them out (a name that is also on the active list stays).
  const inactiveKey = {};
  (manpowerList.inactive || []).forEach(function (n) { if (!activeName[nameKey_(n)]) inactiveKey[nameKey_(n)] = true; });
  delete manpowerList.inactive;   // internal only
  manpower.latestStatus = manpower.latestStatus.filter(function (it) { return !inactiveKey[nameKey_(it.name)]; });
  manpower.latestStatus.forEach(function (it) {
    const key = it.name.toLowerCase();
    it.isTrailerDriver = TRAILER_DRIVER_PATTERN.test(it.position) || TRAILER_DRIVER_PATTERN.test(positionByName[key] || "");
    if (!it.isTrailerDriver) return;
    it.plate = plateByDriver[key] || "";
    const unit = it.plate ? (latestByPlate[it.plate] || latestByKey[plateKey_(it.plate)]) : null;
    it.keys = unit ? unit.keys : "";
    it.keyReceiver = unit ? unit.keyReceiver : "";   // who received this driver's truck key
  });

  return {
    visitors: section("Visitor Status", function () { return readVisitors_(ss); }, { activeVisitors: [], allLogs: [] }),
    fleet: fleet,
    manpower: manpower,
    assignments: assignments,
    assignHistory: assignLog.history,
    plates: plates.list,
    plateHeaders: plates.headers,
    fuel: fuel,
    manpowerHeaders: manpowerList.headers,
    manpowerFormFields: manpowerList.formFields,
    dispatchers: dispatchers,
    talaContainers: talaContainers ? Object.assign({}, talaContainers, {
      moves: undefined,
      storage: section("TALA Storage", function () { return talaStorage_(talaContainers, manpowerList.list, assignments, dispatchers); }, null)
    }) : null,
    manpowerList: manpowerList.list,
    errors: errors
  };
}

function readVisitors_(ss) {
  const rows = readRows_(getSheet_(ss, VISITOR_STATUS_SHEET_NAME), COLS.VISITOR);
  const active = [];
  const all = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const name = str_(r[1]);
    if (!name && !r[0]) continue; // skip blank rows

    const ts = fmtTs_(r[0]);
    const status = str_(r[7]);
    const v = {
      rowIndex: i + 1,
      timestamp: ts.text,
      ts: ts.ms,
      name: name,
      email: str_(r[2]),
      plate: str_(r[3]),
      purpose: str_(r[4]),
      contact: str_(r[5]),
      companion: str_(r[6]),
      status: status,
      updatedBy: str_(r[8])
    };
    all.push(v);

    const lower = status.toLowerCase();
    if (lower.indexOf("deny") === -1 && lower.indexOf("exit") === -1) active.push(v);
  }

  return { activeVisitors: active.reverse(), allLogs: all.slice(-LOG_LIMIT).reverse() };
}

function readFleet_(ss) {
  const rows = readRows_(getSheet_(ss, FLEET_SHEET_NAME), COLS.FLEET);
  const all = [];
  const latestMap = {};

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const plate = str_(r[1]).toUpperCase();
    if (!plate) continue;

    const ts = fmtTs_(r[0]);
    const item = {
      rowIndex: i + 1,
      timestamp: ts.text,
      ts: ts.ms,
      plate: plate,
      driver: str_(r[2]),
      location: str_(r[3]),
      gateAction: str_(r[4]),
      cargoStatus: str_(r[5]),
      maintenanceStatus: str_(r[6]),
      statusH: str_(r[7]),
      statusI: str_(r[8]),
      keys: str_(r[9]) || "NOT SURRENDERED",
      keyReceiver: str_(r[11]) || "-"
    };
    all.push(item);
    latestMap[plateKey_(plate)] = item;   // "NHF 8982" and "NHF8982" are the same truck
  }

  const active = Object.keys(latestMap)
    .map(function (p) { return latestMap[p]; })
    .filter(function (it) { return it.gateAction.toUpperCase() === "ENTRY"; })
    .sort(byOldest_); // longest time lapsed first

  return { active: active, allLogs: all.slice(-LOG_LIMIT).reverse(), latestByPlate: latestMap };
}

// ---------- TALA ----------

const TALA_LOG_HEADERS = ["TIMESTAMP", "PLATE", "ACTION", "CONDITION BEFORE", "CONDITION AFTER", "TALA", "STATUS ROW", "BY"];

/**
 * The STATUS row Fleet Status shows for a truck, re-checked before any edit: same plate, still ENTRY,
 * and no newer record for that truck below it. Returns { row } or { error }.
 */
function liveFleetRow_(sheet, rowIndex, plate) {
  const lastRow = sheet.getLastRow();
  if (rowIndex > lastRow) return { error: "Truck record not found. Please refresh." };
  const row = sheet.getRange(rowIndex, 1, 1, COLS.FLEET).getValues()[0];
  if (str_(row[1]).toUpperCase() !== plate) return { error: "The STATUS sheet changed. Please refresh and try again." };
  if (str_(row[4]).toUpperCase() !== "ENTRY") return { error: plate + " is no longer inside the yard." };
  if (rowIndex < lastRow) {
    const later = sheet.getRange(rowIndex + 1, 2, lastRow - rowIndex, 1).getValues();
    for (let i = 0; i < later.length; i++) {
      if (plateKey_(later[i][0]) === plateKey_(plate)) {
        return { error: plate + " has a newer gate record. Please refresh and try again." };
      }
    }
  }
  return { row: row };
}

function logSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ---------- Audit logs for the History tab ----------
const USER_LOG_SHEET_NAME = "USER LOG";
const MANPOWER_LOG_SHEET_NAME = "MANPOWER LOG";
const TRUCK_LOG_SHEET_NAME = "TRUCK LOG";
const AUDIT_HEADERS = ["TIMESTAMP", "SUBJECT", "ACTION", "BEFORE", "AFTER", "BY"];
function whoOf_(s) { return s ? (s.nickname ? s.nickname + " (" + s.email + ")" : s.email) : "SYSTEM"; }
/** Appends one audit row; never lets a logging problem break the save itself. */
function auditLog_(sheetName, subject, action, before, after, s) {
  try {
    logSheet_(getSpreadsheet_(), sheetName, AUDIT_HEADERS)
      .appendRow([new Date(), str_(subject), str_(action), str_(before).slice(0, 300), str_(after).slice(0, 300), whoOf_(s)]);
  } catch (err) { console.error("auditLog_ " + sheetName, err); }
}

/**
 * Admin → History tab: every logged change between two dates (yyyy-MM-dd), newest first.
 * Sources: CONDITION / 2C / TALA / MAINTENANCE / DISPATCHER / USER / MANPOWER / TRUCK logs, TRUCK ASSIGN,
 * TALA UPLOADS, USERNAME DELETED and FUEL DELETED. Each entry: { ts, type, subject, action, before, after, by }.
 */
function getChangeHistory(token, fromIso, toIso) {
  requireSession_(token);
  try {
    const from = parseIsoDate_(fromIso), toDay = parseIsoDate_(toIso);
    if (!from || !toDay) return { success: false, message: "Please pick both dates." };
    const to = new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate(), 23, 59, 59, 999);
    if (to < from) return { success: false, message: "The end date is before the start date." };
    const ss = getSpreadsheet_(), out = [];
    const inRange = function (d) { return d && d >= from && d <= to; };
    const read = function (name, fn) {
      const sh = ss.getSheetByName(name);
      if (!sh || sh.getLastRow() < 2) return;
      const data = sh.getRange(1, 1, sh.getLastRow(), Math.max(1, sh.getLastColumn())).getValues();
      for (let i = 1; i < data.length; i++) {
        try { const e = fn(data[i], data[0]); if (e && inRange(e.ts)) out.push(e); } catch (err) { /* skip a bad row */ }
      }
    };
    const d = function (v) { return parseSheetDate_(v); };
    const E = function (ts, type, subject, action, before, after, by) {
      return { ts: ts, type: type, subject: str_(subject), action: str_(action), before: str_(before), after: str_(after), by: str_(by) };
    };
    read("CONDITION LOG", function (r) { return E(d(r[0]), "CONDITION", r[1], "CONDITION", r[2], r[3], r[5]); });
    read(OP_LOG_SHEET_NAME, function (r) { return E(d(r[0]), "2C", r[1], "2C STATUS", r[2], r[3], r[5]); });
    read(TALA_LOG_SHEET_NAME, function (r) { return E(d(r[0]), "TALA", r[1], r[2], r[3], r[4] + (r[5] ? " · " + r[5] : ""), r[7]); });
    read(MAINT_LOG_SHEET_NAME, function (r) { return E(d(r[0]), "MAINTENANCE", r[1], "MAINTENANCE" + (str_(r[4]) ? " — " + r[4] : ""), r[2], r[3], r[6]); });
    read("DISPATCHER LOG", function (r) { return E(d(r[0]), "DISPATCHER", r[1], "DISPATCHER", r[2], r[3], r[4]); });
    [[USER_LOG_SHEET_NAME, "USER"], [MANPOWER_LOG_SHEET_NAME, "MANPOWER"], [TRUCK_LOG_SHEET_NAME, "TRUCK"]].forEach(function (x) {
      read(x[0], function (r) { return E(d(r[0]), x[1], r[1], r[2], r[3], r[4], r[5]); });
    });
    read(TRUCK_ASSIGN_SHEET_NAME, function (r) {
      const act = str_(r[3]).toUpperCase() || "ASSIGN";
      return E(d(r[0]), "ASSIGNMENT", r[2], act === "REMOVE" ? "DRIVER REMOVED" : "DRIVER ASSIGNED", act === "REMOVE" ? r[1] : "", act === "REMOVE" ? "" : r[1], r[4]);
    });
    read(TALA_UPLOADS_SHEET_NAME, function (r) { return E(d(r[0]), "TALA UPLOAD", r[1], "REPORT UPLOADED", "", str_(r[2]) + (str_(r[3]) ? " · " + r[3] : ""), r[4]); });
    read(USERS_DELETED_SHEET_NAME, function (r) { return E(d(r[6]), "USER", r[0], "REMOVED", r[1], "", r[7]); });
    read(FUEL_DELETED_SHEET_NAME, function (r, h) {
      const pi = h.findIndex(function (x, k) { return k > 2 && /plate/i.test(str_(x)); });
      return E(d(r[0]), "FUEL", pi >= 0 ? r[pi] : "", "FUEL ENTRY DELETED", "", "", r[1]);
    });
    out.sort(function (a, b) { return b.ts - a.ts; });
    const MAX = 3000;
    return { success: true, total: out.length, entries: out.slice(0, MAX).map(function (e) { e.ts = e.ts.getTime(); return e; }) };
  } catch (err) {
    console.error("getChangeHistory", err);
    return { success: false, message: "Could not read the history: " + err.message };
  }
}

/**
 * Admin → Analytics → Management: how long trucks stay under maintenance. From the MAINTENANCE LOG:
 * a repair starts when the status becomes FOR REPAIR / PENDING PARTS / LINE-UP / UNDER MAINTENANCE and
 * ends when it becomes ROADWORTHY. Repairs overlapping the period are returned (open ones end "now").
 */
function getMaintenanceDurations(token, fromIso, toIso) {
  requireSession_(token);
  try {
    const from = parseIsoDate_(fromIso), toDay = parseIsoDate_(toIso);
    if (!from || !toDay) return { success: false, message: "Please pick both dates." };
    const to = new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate(), 23, 59, 59, 999);
    const sh = getSpreadsheet_().getSheetByName(MAINT_LOG_SHEET_NAME);
    if (!sh || sh.getLastRow() < 2) return { success: true, repairs: [] };
    const data = sh.getRange(2, 1, sh.getLastRow() - 1, MAINT_LOG_HEADERS.length).getValues();
    const isRepair = function (v) { return /REPAIR|PENDING\s*PARTS|LINE\s*-?\s*UP|UNDER\s*MAINT/i.test(str_(v)) && !/ROAD\s*WORTHY/i.test(str_(v)); };
    const isOk = function (v) { return /ROAD\s*WORTHY/i.test(str_(v)); };
    const rows = data.map(function (r) { const d = parseSheetDate_(r[0]); return d ? { t: d.getTime(), plate: str_(r[1]).toUpperCase(), after: str_(r[3]).toUpperCase() } : null; })
      .filter(Boolean).sort(function (a, b) { return a.t - b.t; });
    const open = {}, repairs = [];
    rows.forEach(function (x) {
      const k = plateKey_(x.plate);
      if (isRepair(x.after)) {
        if (!open[k]) open[k] = { plate: x.plate, start: x.t, statuses: [x.after] };
        else if (open[k].statuses.indexOf(x.after) === -1) open[k].statuses.push(x.after);
      } else if (isOk(x.after) && open[k]) {
        repairs.push(Object.assign(open[k], { end: x.t, ongoing: false }));
        delete open[k];
      }
    });
    const now = Date.now();
    Object.keys(open).forEach(function (k) { repairs.push(Object.assign(open[k], { end: now, ongoing: true })); });
    const fromMs = from.getTime(), toMs = to.getTime();
    return { success: true, repairs: repairs.filter(function (r) { return r.start <= toMs && r.end >= fromMs; }) };
  } catch (err) {
    console.error("getMaintenanceDurations", err);
    return { success: false, message: err.message };
  }
}

function talaLogSheet_(ss) {
  return logSheet_(ss, TALA_LOG_SHEET_NAME, TALA_LOG_HEADERS);
}

/**
 * TALA update on a truck's live STATUS row (the row Fleet Status is showing).
 *   BARE  -> LOADED CV (CONDITION = LOADED) / EMPTY CV (CONDITION = EMPTY) / NO AVAILABLE CV (stays BARE)
 *   EMPTY -> UNLOAD (CONDITION = BARE)
 * The row is edited in place, so the truck's ENTRY time (Time Lapsed) is kept; every change is also
 * written to the TALA LOG sheet. Refused when the row is no longer the truck's latest record, the truck
 * has left, or its CONDITION changed since the page loaded.
 */
function updateTalaStatus(token, rowIndex, expectedPlate, action) {
  const s = requireSession_(token, TALA_ROLES);
  try {
    action = str_(action).toUpperCase();
    const rule = TALA_ACTIONS[action];
    if (!rule) return { success: false, message: "Unknown TALA action." };
    rowIndex = Number(rowIndex);
    const plate = str_(expectedPlate).toUpperCase();
    if (!(rowIndex >= 2) || !plate) return { success: false, message: "Invalid truck." };

    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, FLEET_SHEET_NAME);
      const live = liveFleetRow_(sheet, rowIndex, plate);
      if (live.error) return { success: false, message: live.error };
      const row = live.row;

      const before = str_(row[FLEET_CONDITION_COL - 1]).toUpperCase();
      if (before !== rule.when) {
        return { success: false, message: action + " is only allowed when CONDITION is " + rule.when +
          ". " + plate + " is now " + (before || "BLANK") + " — please refresh." };
      }

      const logSheet = talaLogSheet_(ss);   // before writing, so a failure here leaves STATUS untouched
      const after = rule.condition || before;
      if (rule.condition) sheet.getRange(rowIndex, FLEET_CONDITION_COL).setValue(rule.condition);
      sheet.getRange(rowIndex, FLEET_TALA_COL).setValue(rule.tala);

      const by = s.nickname ? s.nickname + " (" + s.email + ")" : s.email;
      logSheet.appendRow([new Date(), plate, action, before, after, rule.tala, rowIndex, by]);

      invalidateDashboard_([]);
      return { success: true, plate: plate, condition: after, tala: rule.tala };
    });
  } catch (err) {
    console.error("updateTalaStatus", err);
    return { success: false, message: "Error updating TALA status: " + err.message };
  }
}

// ---------- CONDITION column (Dispatcher, Admin) ----------

const CONDITION_LOG_HEADERS = ["TIMESTAMP", "PLATE", "CONDITION BEFORE", "CONDITION AFTER", "STATUS ROW", "BY"];
const normName_ = function (v) { return str_(v).toUpperCase().replace(/\s+/g, " "); };

/**
 * Sets CONDITION (STATUS column F: BARE / EMPTY / LOADED) on a truck's live Fleet Status row; logged in CONDITION LOG.
 * A DISPATCHER may only change trucks whose driver (STATUS driver or TRUCK ASSIGN driver) is assigned to them.
 */
function updateCondition(token, rowIndex, expectedPlate, value) {
  const s = requireSession_(token, CONDITION_ROLES);
  try {
    value = str_(value).toUpperCase();
    if (CONDITION_VALUES.indexOf(value) === -1) return { success: false, message: "Please choose BARE, EMPTY or LOADED." };
    rowIndex = Number(rowIndex);
    const plate = str_(expectedPlate).toUpperCase();
    if (!(rowIndex >= 2) || !plate) return { success: false, message: "Invalid truck." };
    const ss = getSpreadsheet_();
    let mine = null;
    if (false) {   // v1.7.0: drivers are no longer assigned to dispatchers; a Dispatcher may set any truck
      const cached = staticCache_();
      const email = str_(s.email).toLowerCase();
      mine = {};
      cached("mplist", function () { return readManpowerList_(ss); }).list
        .forEach(function (m) { if (str_(m.dispatcher).toLowerCase() === email) mine[normName_(m.colA)] = true; });
      const assigned = (cached("assign", function () { return readAssignmentLog_(ss); }).current || [])
        .filter(function (a) { return plateKey_(a.plateNumber) === plateKey_(plate); })[0];
      mine.__assigned = assigned ? normName_(assigned.driverName) : "";
    }
    return withLock_(function () {
      const sheet = getSheet_(ss, FLEET_SHEET_NAME);
      const live = liveFleetRow_(sheet, rowIndex, plate);
      if (live.error) return { success: false, message: live.error };
      if (mine && !mine[normName_(live.row[2])] && !(mine.__assigned && mine[mine.__assigned])) {
        return { success: false, message: plate + "'s driver is not assigned to you. Ask the Admin to set you as the driver's dispatcher." };
      }
      const before = str_(live.row[FLEET_CONDITION_COL - 1]).toUpperCase();
      if (before === value) return { success: true, plate: plate, condition: value, unchanged: true };
      const logSheet = logSheet_(ss, "CONDITION LOG", CONDITION_LOG_HEADERS);   // before writing, so a failure leaves STATUS untouched
      sheet.getRange(rowIndex, FLEET_CONDITION_COL).setValue(value);
      logSheet.appendRow([new Date(), plate, before, value, rowIndex, s.nickname ? s.nickname + " (" + s.email + ")" : s.email]);
      invalidateDashboard_([]);
      return { success: true, plate: plate, condition: value, before: before };
    });
  } catch (err) {
    console.error("updateCondition", err);
    return { success: false, message: "Error updating condition: " + err.message };
  }
}

// ---------- 2C column (Operation) ----------

const OP_LOG_HEADERS = ["TIMESTAMP", "PLATE", "2C BEFORE", "2C AFTER", "STATUS ROW", "BY"];

/** Sets the 2C column (STATUS column H) of a truck's live Fleet Status row; logged in the 2C LOG sheet. */
function update2cStatus(token, rowIndex, expectedPlate, value) {
  const s = requireSession_(token, OP_ROLES);
  try {
    value = str_(value).toUpperCase();
    if (!value) return { success: false, message: "Please choose a 2C status." };
    rowIndex = Number(rowIndex);
    const plate = str_(expectedPlate).toUpperCase();
    if (!(rowIndex >= 2) || !plate) return { success: false, message: "Invalid truck." };
    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, FLEET_SHEET_NAME);
      const live = liveFleetRow_(sheet, rowIndex, plate);
      if (live.error) return { success: false, message: live.error };
      const before = str_(live.row[FLEET_2C_COL - 1]).toUpperCase();
      const condition = str_(live.row[FLEET_CONDITION_COL - 1]).toUpperCase();
      const allowed = OP_STATUSES_BY_CONDITION[condition] || [];
      if (allowed.indexOf(value) === -1) {
        return { success: false, message: allowed.length
          ? value + " is not allowed while CONDITION is " + condition + " (" + allowed.join(" / ") + "). Please refresh."
          : "No 2C status applies while CONDITION is " + (condition || "BLANK") + "." };
      }
      const logSheet = logSheet_(ss, OP_LOG_SHEET_NAME, OP_LOG_HEADERS);
      sheet.getRange(rowIndex, FLEET_2C_COL).setValue(value);
      if (sheet.getMaxColumns() >= FLEET_UPDATED_BY_COL) {
        sheet.getRange(rowIndex, FLEET_UPDATED_BY_COL).setValue(s.nickname || s.email);
      }
      const by = s.nickname ? s.nickname + " (" + s.email + ")" : s.email;
      logSheet.appendRow([new Date(), plate, before, value, rowIndex, by]);
      invalidateDashboard_([]);
      return { success: true, plate: plate, value: value };
    });
  } catch (err) {
    console.error("update2cStatus", err);
    return { success: false, message: "Error updating 2C: " + err.message };
  }
}

// ---------- TALA available containers (uploaded report) ----------

/** The last uploaded TALA report: { reportDate, uploadedAt, uploadedBy, fileName, rows: [...] } or null. */
function readTalaContainers_(ss) {
  const moves = readTalaMoves_(ss);
  const empty = moves ? { rows: [], moves: moves } : null;
  const sheet = ss.getSheetByName(TALA_CONTAINERS_SHEET_NAME);
  if (!sheet) return empty;
  const data = readRows_(sheet, TALA_CONTAINER_HEADERS.length + 4);
  if (data.length < 2) return empty;
  const h = data[0].map(function (x) { return str_(x).toUpperCase(); });
  const col = function (t) { return h.indexOf(t); };
  const meta = { reportDate: "", uploadedAt: null, uploadedBy: "", fileName: "" };
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (!str_(r[col("CONTAINER NO.")])) continue;
    if (!meta.uploadedAt) {
      const up = parseSheetDate_(r[col("UPLOADED AT")]);
      meta.uploadedAt = up ? up.getTime() : null;
      meta.uploadedBy = str_(r[col("UPLOADED BY")]);
      meta.reportDate = str_(r[col("REPORT DATE")]);
      meta.fileName = str_(r[col("FILE")]);
    }
    const lct = r[col("LCT")] instanceof Date ? r[col("LCT")].getTime() : null;
    rows.push({
      container: str_(r[col("CONTAINER NO.")]).toUpperCase(), principal: str_(r[col("PRINCIPAL")]).toUpperCase(),
      line: str_(r[col("SHIPPING LINE")]).toUpperCase(), size: str_(r[col("SIZE")]).replace(/\D/g, ""),
      days: toNumber_(r[col("DAYS STORED")]), condition: str_(r[col("CONDITION")]).toUpperCase(),
      classification: str_(r[col("CLASSIFICATION")]).toUpperCase(), destination: str_(r[col("DESTINATION")]).toUpperCase(),
      lct: lct, status: str_(r[col("STATUS")]).toUpperCase(), comments: str_(r[col("COMMENTS")])
    });
  }
  return Object.assign(meta, { rows: rows, moves: moves });
}

/** 20-footer → "20", everything bigger (40', 45') → "40". */
function talaSizeBucket_(v) { return /^\s*20/.test(str_(v)) ? "20" : "40"; }

/**
 * Movements ledger → the containers 2C is storing now: a container whose latest uploaded move is IN
 * (brought in by a 2C driver) and that no later upload shows going OUT.
 */
function readTalaMoves_(ss) {
  const sheet = ss.getSheetByName(TALA_MOVES_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = readRows_(sheet, TALA_MOVE_HEADERS.length);
  const last = {}, firstMove = {};
  let lastUpload = null;
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const container = str_(r[3]).toUpperCase(), move = str_(r[1]).toUpperCase();
    if (!container || (move !== "IN" && move !== "OUT")) continue;
    const d = parseSheetDate_(r[2]), ts = d ? d.getTime() : 0;
    const prev = last[container];
    if (!prev || ts >= prev.ts) last[container] = { container: container, move: move, ts: ts, size: talaSizeBucket_(r[4]), line: str_(r[5]).toUpperCase(),
                                                   driver: str_(r[8]).toUpperCase(), plate: str_(r[9]).toUpperCase() };
    if (!firstMove[container] || ts < firstMove[container].ts) firstMove[container] = { ts: ts, move: move };
    const up = parseSheetDate_(r[13]);
    if (up && (!lastUpload || up.getTime() >= lastUpload.uploadedAt)) lastUpload = { uploadedAt: up.getTime(), fileName: str_(r[12]), by: str_(r[14]) };
  }
  const keys = Object.keys(last);
  const stored = keys.map(function (k) { return last[k]; }).filter(function (x) { return x.move === "IN"; })
    .map(function (x) { delete x.move; return x; });
  // pulled out but brought in before the first uploaded report (not part of the count)
  const outBefore = keys.filter(function (k) { return firstMove[k].move === "OUT"; }).length;
  return { stored: stored, outBefore: outBefore, lastUpload: lastUpload, total: data.length - 1 };
}

/** Name → comparable words: "CABACABA, JIMMY" and "Jimmy D. Cabacaba" share CABACABA + JIMMY. */
function nameWords_(v) {
  return str_(v).toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/).filter(function (w) { return w.length > 1 && !/^(JR|SR|II|III|IV)$/.test(w); });
}

/**
 * Stored-by-2C counter: total (from the uploaded Movements Reports), limit / balance, and the stored containers
 * per dispatcher (report DRIVER → MANPOWER name → DISPATCHER; else the PLATE's TRUCK ASSIGN driver).
 */
function talaStorage_(tala, manpowerList, assignments, dispatchers) {
  if (!tala || !tala.moves) return null;
  const mv = tala.moves;
  const c20 = mv.stored.filter(function (x) { return x.size === "20"; }).length;
  const c40 = mv.stored.length - c20;
  const people = (manpowerList || []).map(function (m) { return { name: str_(m.colA).toUpperCase(), words: nameWords_(m.colA), dispatcher: str_(m.dispatcher).toLowerCase() }; });
  const byName = {};
  people.forEach(function (p) { byName[p.name] = p; });
  const findPerson = function (driver) {
    const w = nameWords_(driver);
    if (!w.length) return null;
    const hits = people.filter(function (p) {
      return p.words.length && (w.every(function (x) { return p.words.indexOf(x) !== -1; }) || p.words.every(function (x) { return w.indexOf(x) !== -1; }));
    });
    return hits.length === 1 ? hits[0] : null;   // two people with the same words → not sure, try the plate
  };
  const driverByPlate = {};
  (assignments || []).forEach(function (a) { driverByPlate[plateKey_(a.plateNumber)] = str_(a.driverName).toUpperCase(); });
  const nick = {};
  (dispatchers || []).forEach(function (d) { nick[d.email] = d.nickname || d.email; });
  const groups = {};
  mv.stored.forEach(function (x) {
    const p = findPerson(x.driver) || byName[driverByPlate[plateKey_(x.plate)] || ""] || null;
    const key = p && p.dispatcher ? p.dispatcher : "";
    const g = groups[key] || (groups[key] = { email: key, name: key ? (nick[key] || key) : "NO DISPATCHER", c20: 0, c40: 0, total: 0, drivers: {} });
    g["c" + x.size]++; g.total++;
    const dn = x.driver || (p && p.name) || x.plate || "-";
    g.drivers[dn] = (g.drivers[dn] || 0) + 1;
  });
  const byDispatcher = Object.keys(groups).map(function (k) {
    const g = groups[k];
    g.drivers = Object.keys(g.drivers).map(function (d) { return { driver: d, count: g.drivers[d] }; })
      .sort(function (a, b) { return b.count - a.count || (a.driver < b.driver ? -1 : 1); });
    return g;
  }).sort(function (a, b) { return (a.email ? 0 : 1) - (b.email ? 0 : 1) || b.total - a.total || (a.name < b.name ? -1 : 1); });
  return {
    limit: TALA_2C_LIMIT, c20: c20, c40: c40, total: c20 + c40, balance: TALA_2C_LIMIT - (c20 + c40),
    lastUpload: mv.lastUpload, outBefore: mv.outBefore, moves: mv.total, byDispatcher: byDispatcher
  };
}

/**
 * TALA CONTROLLER upload of a TALA Movements Report. payload = { fileName, period, rows: [{ move: "IN"|"OUT", ts,
 * container, size, line, condition, consignee, driver, plate, principal, trucking }] }. New moves are added to the
 * TALA 2C MOVEMENTS ledger (the same container + move + time is skipped, so a file can be uploaded twice).
 */
function uploadTalaMovements(token, payload) {
  const s = requireSession_(token, TALA_UPLOAD_ROLES);
  return talaMovesSave_(payload, s.nickname ? s.nickname + " (" + s.email + ")" : s.email);
}
/** Saves a parsed Movements Report (page upload or the automatic Gmail import). */
function talaMovesSave_(payload, by) {
  try {
    payload = payload || {};
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    if (!rows.length) return { success: false, message: "No container movements found in the file." };
    if (rows.length > 5000) return { success: false, message: "The file has too many rows (max 5,000)." };
    const now = new Date();
    const fileName = str_(payload.fileName).slice(0, 120), period = str_(payload.period).slice(0, 80);
    let other = 0, bad = 0;
    const clean = [];
    rows.forEach(function (r) {
      r = r || {};
      const move = str_(r.move).toUpperCase(), container = str_(r.container).toUpperCase().replace(/\s+/g, ""), ts = Number(r.ts);
      if ((move !== "IN" && move !== "OUT") || !container || !(ts > 0)) { bad++; return; }
      if (str_(r.trucking) && !/\b2C\b/i.test(str_(r.trucking))) { other++; return; }   // another trucking company's container
      const cut = function (v) { return str_(v).slice(0, 120); };
      clean.push([container + "|" + move + "|" + Math.floor(ts / 60000), move, new Date(ts), container, cut(r.size), cut(r.line).toUpperCase(),
                  cut(r.condition).toUpperCase(), cut(r.consignee), cut(r.driver).toUpperCase(), cut(r.plate).toUpperCase(),
                  cut(r.principal).toUpperCase(), cut(r.trucking).toUpperCase(), fileName, now, by]);
    });
    if (!clean.length) return { success: false, message: "No 2C container movements found in the file." };
    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = logSheet_(ss, TALA_MOVES_SHEET_NAME, TALA_MOVE_HEADERS);
      const seen = {};
      if (sheet.getLastRow() >= 2) sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().forEach(function (k) { seen[str_(k[0])] = true; });
      const add = clean.filter(function (r) { if (seen[r[0]]) return false; seen[r[0]] = true; return true; });
      const nIn = add.filter(function (r) { return r[1] === "IN"; }).length, nOut = add.length - nIn;
      if (add.length) {
        const start = sheet.getLastRow() + 1;
        sheet.getRange(start, 1, add.length, TALA_MOVE_HEADERS.length).setValues(add);
        sheet.getRange(start, 3, add.length, 1).setNumberFormat("mm/dd/yyyy hh:mm");
      }
      logSheet_(ss, TALA_UPLOADS_SHEET_NAME, ["UPLOADED AT", "FILE", "REPORT DATE", "CONTAINERS", "BY"])
        .appendRow([now, fileName, "MOVEMENTS " + period, add.length + " new (" + nIn + " IN, " + nOut + " OUT)", by]);
      SpreadsheetApp.flush();
      if (add.length) invalidateDashboard_(["tala"]);
      const skipped = clean.length - add.length;
      return { success: true, added: add.length, in: nIn, out: nOut, skipped: skipped, other: other,
               message: "Movements: " + nIn + " IN, " + nOut + " OUT added" + (skipped ? " · " + skipped + " already uploaded" : "") +
                        (other ? " · " + other + " not 2C" : "") + (bad ? " · " + bad + " rows without date/container" : "") + "." };
    });
  } catch (err) {
    console.error("uploadTalaMovements", err);
    return { success: false, message: "Upload failed: " + err.message };
  }
}

/**
 * TALA CONTROLLER upload. payload = { fileName, reportDate, rows: [[17 values in TALA_CONTAINER_HEADERS order]],
 * lct: [ms|null per row] } (the page reads the CSV / Excel file and finds the container table).
 * Replaces the TALA CONTAINERS sheet with this report and logs it in TALA UPLOADS.
 */
function uploadTalaReport(token, payload) {
  const s = requireSession_(token, TALA_UPLOAD_ROLES);
  return talaReportSave_(payload, s.nickname ? s.nickname + " (" + s.email + ")" : s.email);
}
/** Saves a parsed Available Report (page upload or the automatic Gmail import). */
function talaReportSave_(payload, by) {
  try {
    payload = payload || {};
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    if (!rows.length) return { success: false, message: "No containers found in the file." };
    if (rows.length > 5000) return { success: false, message: "The file has too many rows (max 5,000)." };
    const now = new Date();
    const fileName = str_(payload.fileName).slice(0, 120), reportDate = str_(payload.reportDate).slice(0, 40);
    const out = rows.map(function (r, i) {
      const v = TALA_CONTAINER_HEADERS.map(function (_, c) { return str_(r[c]).slice(0, 200); });
      const ms = payload.lct && Number(payload.lct[i]);
      v[9] = ms ? new Date(ms) : v[9];                          // LCT as a real date
      v[4] = toNumber_(v[4]) === null ? v[4] : toNumber_(v[4]); // DAYS STORED as a number
      return v.concat([reportDate, fileName, i === 0 ? now : "", i === 0 ? by : ""]);
    });
    out[0][19] = now; out[0][20] = by;
    return withLock_(function () {
      const ss = getSpreadsheet_();
      let sheet = ss.getSheetByName(TALA_CONTAINERS_SHEET_NAME);
      if (!sheet) sheet = ss.insertSheet(TALA_CONTAINERS_SHEET_NAME);
      sheet.clearContents();
      const headers = TALA_CONTAINER_HEADERS.concat(["REPORT DATE", "FILE", "UPLOADED AT", "UPLOADED BY"]);
      if (sheet.getMaxColumns() < headers.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
      sheet.getRange(2, 1, out.length, headers.length).setValues(out);
      sheet.getRange(2, 10, out.length, 1).setNumberFormat("mm/dd/yyyy hh:mm");
      sheet.setFrozenRows(1);
      logSheet_(ss, TALA_UPLOADS_SHEET_NAME, ["UPLOADED AT", "FILE", "REPORT DATE", "CONTAINERS", "BY"])
        .appendRow([now, fileName, reportDate, out.length, by]);
      SpreadsheetApp.flush();
      invalidateDashboard_(["tala"]);
      return { success: true, count: out.length, message: out.length + " containers uploaded." };
    });
  } catch (err) {
    console.error("uploadTalaReport", err);
    return { success: false, message: "Upload failed: " + err.message };
  }
}

// ---------- Maintenance column ----------

const MAINT_LOG_HEADERS = ["TIMESTAMP", "PLATE", "MAINTENANCE BEFORE", "MAINTENANCE AFTER", "REMARKS", "STATUS ROW", "BY"];

/**
 * Sets the MAINTENANCE column (STATUS column G) of a truck's live Fleet Status row to one of
 * MAINTENANCE_OPTIONS. The row is edited in place (ENTRY time kept); the change and optional
 * remarks are recorded in the MAINTENANCE LOG sheet.
 */
function updateMaintenanceStatus(token, rowIndex, expectedPlate, status, remarks) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    status = str_(status).toUpperCase();
    if (MAINTENANCE_OPTIONS.indexOf(status) === -1) return { success: false, message: "Please choose a maintenance status." };
    remarks = str_(remarks).slice(0, 500);
    rowIndex = Number(rowIndex);
    const plate = str_(expectedPlate).toUpperCase();
    if (!(rowIndex >= 2) || !plate) return { success: false, message: "Invalid truck." };

    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, FLEET_SHEET_NAME);
      const live = liveFleetRow_(sheet, rowIndex, plate);
      if (live.error) return { success: false, message: live.error };
      const before = str_(live.row[FLEET_MAINT_COL - 1]).toUpperCase();
      const logSheet = logSheet_(ss, MAINT_LOG_SHEET_NAME, MAINT_LOG_HEADERS);
      sheet.getRange(rowIndex, FLEET_MAINT_COL).setValue(status);
      const by = s.nickname ? s.nickname + " (" + s.email + ")" : s.email;
      logSheet.appendRow([new Date(), plate, before, status, remarks, rowIndex, by]);
      invalidateDashboard_([]);
      return { success: true, plate: plate, maintenance: status };
    });
  } catch (err) {
    console.error("updateMaintenanceStatus", err);
    return { success: false, message: "Error updating maintenance status: " + err.message };
  }
}

/**
 * Truck IN / OUT movements between two dates (yyyy-MM-dd, inclusive), for the In / Out report.
 * STATUS rows are visits: TIMESTAMP = time in, EXIT TIME column (found by its header) = time out.
 * A row marked EXIT with no EXIT TIME column/value counts as an OUT at its TIMESTAMP.
 */
function getGateMovements(token, fromIso, toIso) {
  requireSession_(token, DASHBOARD_ROLES);   // read-only, part of Fleet Status (TALA can view)
  try {
    const from = parseIsoDate_(fromIso), toDay = parseIsoDate_(toIso);
    if (!from || !toDay) return { success: false, message: "Please pick both dates." };
    const to = new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate(), 23, 59, 59, 999);
    if (to < from) return { success: false, message: "The end date is before the start date." };
    if (to - from > 370 * 86400000) return { success: false, message: "Please pick a range of one year or less." };

    const sheet = getSheet_(getSpreadsheet_(), FLEET_SHEET_NAME);
    const lastCol = Math.max(COLS.FLEET, sheet.getLastColumn());
    const data = readRows_(sheet, lastCol);
    if (!data.length) return { success: true, movements: [], insideAtEnd: [], hasExitTime: false };
    const exitCol = data[0].findIndex(function (h) { return /exit\s*time|time\s*out/i.test(str_(h)); });
    const tz = Session.getScriptTimeZone();
    const fmt = function (d, f) { return Utilities.formatDate(d, tz, f); };
    const fromMs = from.getTime(), toMs = to.getTime();

    const moves = [];
    const lastByPlate = {};            // latest visit that started before the end of the range
    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      const plate = str_(r[1]).toUpperCase().replace(/\s+/g, " ");
      if (!plate) continue;
      const tIn = parseSheetDate_(r[0]);
      if (!tIn) continue;
      const gate = str_(r[4]).toUpperCase();
      const exitAt = exitCol >= 0 ? parseSheetDate_(r[exitCol]) : null;
      const base = {
        plate: plate, driver: str_(r[2]), gate: str_(r[3]), cargo: str_(r[5]), maintenance: str_(r[6]),
        cargoStatus: str_(r[5]), maintenanceStatus: str_(r[6]),   // same names the page's badge helpers use
        statusH: str_(r[7]), statusI: str_(r[8]), keys: str_(r[9]) || "NOT SURRENDERED", receiver: str_(r[11])
      };
      const push = function (type, d, extra) {
        const ms = d.getTime();
        if (ms < fromMs || ms > toMs) return;
        const dateOnly = !(d.getHours() || d.getMinutes() || d.getSeconds());
        moves.push(Object.assign({ type: type, ts: ms, day: fmt(d, "yyyy-MM-dd"), time: dateOnly && type === "OUT" ? "" : fmt(d, "HH:mm") }, base, extra || {}));
      };
      const isExitOnly = !exitAt && gate === "EXIT" && exitCol < 0;
      if (isExitOnly) {
        push("OUT", tIn, {});
      } else {
        push("IN", tIn, {});
        if (exitAt) {
          const dateOnly = !(exitAt.getHours() || exitAt.getMinutes() || exitAt.getSeconds());
          push("OUT", exitAt, { inAt: fmt(tIn, "yyyy-MM-dd HH:mm"), insideMs: dateOnly ? null : Math.max(0, exitAt - tIn) });
        }
      }
      if (tIn.getTime() <= toMs) {
        const key = plateKey_(plate);
        const prev = lastByPlate[key];
        if (!prev || tIn.getTime() >= prev.tIn) {
          lastByPlate[key] = { plate: plate, driver: base.driver, tIn: tIn.getTime(),
            inside: isExitOnly ? false : (exitAt ? exitAt.getTime() > toMs : gate !== "EXIT") };
        }
      }
    }
    moves.sort(function (a, b) { return a.ts - b.ts || (a.type === "IN" ? -1 : 1); });
    const insideAtEnd = Object.keys(lastByPlate).map(function (k) { return lastByPlate[k]; })
      .filter(function (v) { return v.inside; })
      .map(function (v) { return { plate: v.plate, driver: v.driver, since: fmt(new Date(v.tIn), "yyyy-MM-dd HH:mm") }; })
      .sort(function (a, b) { return a.plate < b.plate ? -1 : 1; });
    return { success: true, movements: moves, insideAtEnd: insideAtEnd, hasExitTime: exitCol >= 0 };
  } catch (err) {
    console.error("getGateMovements", err);
    return { success: false, message: err.message };
  }
}

function readManpowerLog_(ss) {
  const rows = readRows_(getSheet_(ss, MANPOWER_SHEET_NAME), COLS.MANPOWER_LOG);
  const all = [];
  const latestMap = {};

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const name = str_(r[1]);
    if (!name) continue;

    const ts = fmtTs_(r[0]);
    const item = {
      timestamp: ts.text,
      ts: ts.ms,
      name: name,
      position: str_(r[2]),
      location: str_(r[3]),
      actionStatus: str_(r[4]),
      remarks: str_(r[5]),
      user: str_(r[6])
    };
    all.push(item);
    latestMap[name.toLowerCase()] = item;
  }

  const latest = Object.keys(latestMap)
    .map(function (k) { return latestMap[k]; })
    .filter(function (it) { return !MANPOWER_EXIT_PATTERN.test(it.actionStatus); })
    .sort(byOldest_); // longest time lapsed first

  return { latestStatus: latest, allLogs: all.slice(-LOG_LIMIT).reverse(), latestByName: latestMap };
}

/**
 * One person's EmployeeLog entries between two dates (yyyy-MM-dd, inclusive), for the employee popup
 * (In / Out record + analytics). Also returns the last entry before the period, so the page knows
 * whether the person was already inside when the period started.
 */
function getManpowerRecord(token, name, fromIso, toIso) {
  requireSession_(token, HR_ROLES);
  try {
    const from = parseIsoDate_(fromIso), toDay = parseIsoDate_(toIso);
    if (!from || !toDay) return { success: false, message: "Please pick both dates." };
    const to = new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate(), 23, 59, 59, 999);
    if (to < from) return { success: false, message: "The end date is before the start date." };
    if (to - from > 370 * 86400000) return { success: false, message: "Please pick a range of one year or less." };
    const key = str_(name).toLowerCase().replace(/\s+/g, " ");
    if (!key) return { success: false, message: "No name." };

    const rows = readRows_(getSheet_(getSpreadsheet_(), MANPOWER_SHEET_NAME), COLS.MANPOWER_LOG);
    const tz = Session.getScriptTimeZone();
    const entries = [];
    let before = null;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (str_(r[1]).toLowerCase().replace(/\s+/g, " ") !== key) continue;
      const d = parseSheetDate_(r[0]);
      if (!d) continue;
      const action = str_(r[4]);
      const e = { ts: d.getTime(), day: Utilities.formatDate(d, tz, "yyyy-MM-dd"), time: Utilities.formatDate(d, tz, "HH:mm"),
                  action: action, type: MANPOWER_EXIT_PATTERN.test(action) ? "OUT" : "IN", location: str_(r[3]), remarks: str_(r[5]), user: str_(r[6]) };
      if (d < from) { if (!before || e.ts >= before.ts) before = e; }
      else if (d <= to) entries.push(e);
    }
    entries.sort(function (a, b) { return a.ts - b.ts; });
    let truckOut = [];
    try { truckOut = driverTruckOutside_(getSpreadsheet_(), key, from.getTime() - 7 * 86400000, to.getTime()); }
    catch (e) { console.error("driverTruckOutside_", e); }
    return { success: true, entries: entries, before: before, truckOut: truckOut };
  } catch (err) {
    console.error("getManpowerRecord", err);
    return { success: false, message: err.message };
  }
}

/**
 * When this driver's truck was outside the yard: [[fromMs, toMs, plate], ...] overlapping the window.
 * A truck counts as the driver's when the STATUS row that took it out names the driver, or the truck
 * was assigned to the driver (TRUCK ASSIGN history) when it went out. STATUS rows are visits:
 * TIMESTAMP = in, EXIT TIME column = out (a row marked EXIT without that column = out at TIMESTAMP).
 */
function driverTruckOutside_(ss, nameKey, fromMs, toMs) {
  const spans = readAssignmentLog_(ss).history
    .filter(function (h) { return str_(h.driver).toLowerCase().replace(/\s+/g, " ") === nameKey; })
    .map(function (h) { return { key: plateKey_(h.plate), from: h.from || 0, to: h.to || Infinity }; });
  const sheet = getSheet_(ss, FLEET_SHEET_NAME);
  const data = readRows_(sheet, Math.max(COLS.FLEET, sheet.getLastColumn()));
  if (!data.length) return [];
  const exitCol = data[0].findIndex(function (h) { return /exit\s*time|time\s*out/i.test(str_(h)); });
  const byPlate = {};
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const plate = str_(r[1]).toUpperCase().replace(/\s+/g, " ");
    const tIn = parseSheetDate_(r[0]);
    if (!plate || !tIn) continue;
    const ev = byPlate[plateKey_(plate)] || (byPlate[plateKey_(plate)] = []);
    const driver = str_(r[2]).toLowerCase().replace(/\s+/g, " ");
    const exitAt = exitCol >= 0 ? parseSheetDate_(r[exitCol]) : null;
    if (!exitAt && str_(r[4]).toUpperCase() === "EXIT" && exitCol < 0) ev.push({ t: tIn.getTime(), out: true, plate: plate, driver: driver });
    else {
      ev.push({ t: tIn.getTime(), out: false });
      if (exitAt) ev.push({ t: exitAt.getTime(), out: true, plate: plate, driver: driver });
    }
  }
  const out = [];
  Object.keys(byPlate).forEach(function (k) {
    const ev = byPlate[k].sort(function (a, b) { return a.t - b.t; });
    for (let i = 0; i < ev.length; i++) {
      if (!ev[i].out) continue;
      const o = ev[i];
      let back = null;
      for (let j = i + 1; j < ev.length; j++) { if (!ev[j].out) { back = ev[j].t; break; } }
      const end = back === null ? Date.now() : back;
      if (end < fromMs || o.t > toMs) continue;
      const mine = o.driver === nameKey || spans.some(function (s) { return s.key === k && o.t >= s.from && o.t <= s.to; });
      if (mine) out.push([o.t, end, o.plate]);
    }
  });
  return out.sort(function (a, b) { return a[0] - b[0]; });
}

/**
 * Replays the TRUCK ASSIGN log in time order (the sheet may have been sorted or edited, so row
 * order is not trusted). Returns the current assignments and every assignment period:
 *   history: [{ driver, plate, from, to }]  (ms; `to` is null while still assigned)
 */
function readAssignmentLog_(ss) {
  const sheet = ss.getSheetByName(TRUCK_ASSIGN_SHEET_NAME);
  if (!sheet) return { current: [], history: [] };
  const data = readRows_(sheet, COLS.ASSIGN);

  const events = [];
  let lastMs = 0;
  for (let i = 1; i < data.length; i++) {
    const driver = str_(data[i][1]);
    if (!driver) continue;
    const d = parseSheetDate_(data[i][0]);
    const ms = d ? d.getTime() : lastMs;   // undated rows keep their place
    lastMs = ms;
    events.push({ ms: ms, row: i, driver: driver, plate: str_(data[i][2]).toUpperCase(),
                  action: (str_(data[i][3]) || "ASSIGN").toUpperCase() });
  }
  events.sort(function (a, b) { return a.ms - b.ms || a.row - b.row; });

  const map = {};
  const history = [];
  const close = function (key, ms) {
    const cur = map[key];
    if (!cur) return;
    history.push({ driver: cur.driverName, plate: cur.plateNumber, from: cur.from || null, to: ms || null });
    delete map[key];
  };
  events.forEach(function (e) {
    const key = e.driver.toLowerCase();
    if (e.action === "ASSIGN") {
      // a new assignment of the same truck ends whoever had it before
      Object.keys(map).forEach(function (k) {
        if (k !== key && plateKey_(map[k].plateNumber) === plateKey_(e.plate)) close(k, e.ms);
      });
      if (map[key] && plateKey_(map[key].plateNumber) === plateKey_(e.plate)) return; // duplicate row
      close(key, e.ms);
      map[key] = { plateNumber: e.plate, driverName: e.driver, from: e.ms };
    } else if (e.action === "REMOVE") {
      close(key, e.ms);
    }
  });

  const current = Object.keys(map).map(function (k) {
    const a = map[k];
    history.push({ driver: a.driverName, plate: a.plateNumber, from: a.from || null, to: null });
    return { plateNumber: a.plateNumber, driverName: a.driverName, since: a.from || null };
  });
  history.sort(function (a, b) { return (b.from || 0) - (a.from || 0); });
  return { current: current, history: history };
}

function readAssignments_(ss) {
  return readAssignmentLog_(ss).current;
}

/** Number from a cell: 1,234.50 / "₱1,234.50" / "PHP 1,234" -> 1234.5 ; blank or text -> null */
function toNumber_(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  const t = str_(v).replace(/[₱,\s]|php/gi, "");
  if (!t || !/^-?\d*\.?\d+$/.test(t)) return null;
  return Number(t);
}

/** Which FUEL column is which, found from the row-1 titles (0-based, -1 when absent). */
function fuelCols_(headers) {
  const find = function (re, exclude) {
    for (let c = 0; c < headers.length; c++) {
      if (exclude && exclude.indexOf(c) !== -1) continue;
      if (re.test(str_(headers[c]))) return c;
    }
    return -1;
  };
  const cols = {};
  cols.date = find(FUEL_COLUMN_PATTERNS.date);
  cols.plate = find(FUEL_COLUMN_PATTERNS.plate);
  cols.odometer = find(FUEL_COLUMN_PATTERNS.odometer);
  cols.price = find(FUEL_COLUMN_PATTERNS.price);
  cols.liters = find(FUEL_COLUMN_PATTERNS.liters, [cols.price, cols.odometer]);
  cols.amount = find(FUEL_COLUMN_PATTERNS.amount, [cols.price, cols.liters, cols.odometer]);
  return cols;
}

/** "NIO  4563" / "nio-4563" / "NIO4563" -> "NIO4563" (used to match the same truck). */
function plateKey_(v) {
  return str_(v).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * FUEL sheet with automatic consumption per fill-up:
 *   km/L = (this odometer - previous fill-up odometer of the same truck) / liters added now
 * Flags: LOW (below MIN_KM_PER_LITER), CHECK_ODOMETER (reading went down / didn't move),
 *        FIRST (no earlier fill-up to compare), NO_ODOMETER / NO_LITERS (missing values).
 */
function readFuel_(ss, tankRefills) {
  tankRefills = tankRefills || [];
  const sheet = getSheet_(ss, FUEL_SHEET_NAME);
  const lastCol = sheet.getLastColumn();
  const empty = { headers: [], rows: [], cols: {}, totalRows: 0, minKmPerLiter: MIN_KM_PER_LITER, tank: tankSummary_(tankRefills, []) };
  if (lastCol < 1) return empty;
  const data = readRows_(sheet, lastCol);
  if (data.length === 0) return empty;

  const headers = data[0].map(function (h, c) { return str_(h) || "COLUMN " + (c + 1); });
  const cols = fuelCols_(headers);

  const tz = Session.getScriptTimeZone();
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (!r.some(function (v) { return str_(v) !== ""; })) continue; // blank row

    let ms = null;
    const cells = r.map(function (v, c) {
      if (v instanceof Date) {
        if (c === cols.date) ms = v.getTime();
        const hasTime = v.getHours() || v.getMinutes();
        return Utilities.formatDate(v, tz, hasTime ? "yyyy-MM-dd HH:mm" : "yyyy-MM-dd");
      }
      return typeof v === "number" ? v : str_(v);
    });
    if (ms === null && cols.date >= 0 && str_(r[cols.date])) {
      const d = parseSheetDate_(r[cols.date]);   // text dates are day-first
      if (d) {
        ms = d.getTime();
        cells[cols.date] = Utilities.formatDate(d, tz, (d.getHours() || d.getMinutes()) ? "yyyy-MM-dd HH:mm" : "yyyy-MM-dd");
      }
    }
    const plate = cols.plate >= 0 ? str_(r[cols.plate]).toUpperCase().replace(/\s+/g, " ") : "";
    rows.push({
      rowIndex: i + 1, ts: ms, cells: cells,
      plate: plate, plateKey: plateKey_(plate),
      liters: cols.liters >= 0 ? toNumber_(r[cols.liters]) : null,
      odometer: cols.odometer >= 0 ? toNumber_(r[cols.odometer]) : null,
      amount: cols.amount >= 0 ? toNumber_(r[cols.amount]) : null
    });
  }

  // ---- 1) merge fill-ups of the same truck that are within REFUEL_MERGE_MINUTES ----
  const ordered = rows.slice().sort(function (a, b) {
    if (a.plateKey !== b.plateKey) return a.plateKey < b.plateKey ? -1 : 1;
    return ((a.ts || 0) - (b.ts || 0)) || (a.rowIndex - b.rowIndex);
  });
  const windowMs = REFUEL_MERGE_MINUTES * 60 * 1000;
  const refuels = [];
  let cur = null;
  ordered.forEach(function (e) {
    const sameRefuel = cur && e.plateKey && e.plateKey === cur.plateKey &&
      e.ts !== null && cur.ts !== null && e.ts - cur.ts <= windowMs;
    if (!sameRefuel) {
      cur = { rowIndex: e.rowIndex, ts: e.ts, cells: e.cells.slice(), plate: e.plate, plateKey: e.plateKey,
              liters: e.liters, odometer: e.odometer, amount: e.amount, parts: [] };
      refuels.push(cur);
    } else {
      if (e.liters !== null) cur.liters = (cur.liters || 0) + e.liters;
      if (e.amount !== null) cur.amount = (cur.amount || 0) + e.amount;
      if (e.odometer !== null && (cur.odometer === null || e.odometer > cur.odometer)) cur.odometer = e.odometer;
    }
    cur.parts.push({
      rowIndex: e.rowIndex,
      time: cols.date >= 0 ? String(e.cells[cols.date]) : "",
      liters: e.liters, odometer: e.odometer,
      cells: e.cells
    });
  });
  refuels.forEach(function (g) {
    g.merged = g.parts.length;
    if (g.merged > 1) {                                   // show the combined values in the row
      if (g.liters !== null) g.liters = Math.round(g.liters * 1000) / 1000;
      if (cols.liters >= 0 && g.liters !== null) g.cells[cols.liters] = g.liters;
      if (cols.odometer >= 0 && g.odometer !== null) g.cells[cols.odometer] = g.odometer;
      if (cols.amount >= 0 && g.amount !== null) g.cells[cols.amount] = Math.round(g.amount * 100) / 100;
    } else {
      delete g.parts;                                     // keep the payload small
    }
  });

  // ---- 2) consumption: walk each truck's refuels in time order ----
  let lastKey = null, lastOdo = null;
  refuels.forEach(function (e) {
    if (e.plateKey !== lastKey) { lastKey = e.plateKey; lastOdo = null; }
    e.prevOdometer = lastOdo;
    e.distance = null; e.kmPerLiter = null;
    if (e.odometer === null) { e.flag = "NO_ODOMETER"; return; }
    if (lastOdo === null) { e.flag = "FIRST"; lastOdo = e.odometer; return; }
    const dist = e.odometer - lastOdo;
    if (dist <= 0) { e.flag = "CHECK_ODOMETER"; return; }   // keep comparing against the last good reading
    e.distance = dist;
    lastOdo = e.odometer;
    if (!e.liters || e.liters <= 0) { e.flag = "NO_LITERS"; return; }
    e.kmPerLiter = Math.round((dist / e.liters) * 100) / 100;
    e.flag = e.kmPerLiter < MIN_KM_PER_LITER ? "LOW" : "OK";
  });
  rows.length = 0;
  Array.prototype.push.apply(rows, refuels);

  // ---- 3) fuel tank: running balance across deliveries and refuels (all rows, not just the ones sent) ----
  const tank = tankSummary_(tankRefills, refuels);

  // newest first (by date when there is one, otherwise by sheet order)
  if (cols.date >= 0) rows.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0) || b.rowIndex - a.rowIndex; });
  else rows.reverse();

  return {
    headers: headers,
    rows: rows.slice(0, FUEL_LIMIT),
    totalRows: rows.length,
    cols: cols,
    minKmPerLiter: MIN_KM_PER_LITER,
    mergeMinutes: REFUEL_MERGE_MINUTES,
    tank: tank
  };
}

// ---------- Fuel tank ----------

/** FUEL TANK sheet -> [{ rowIndex, ts, date, liters, amount, supplier, remarks, addedBy }] (oldest first). */
function readTankRefills_(ss) {
  const sheet = ss.getSheetByName(TANK_SHEET_NAME);
  if (!sheet) return [];
  const data = readRows_(sheet, TANK_HEADERS.length);
  const tz = Session.getScriptTimeZone();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const d = parseSheetDate_(r[0]);
    const liters = toNumber_(r[1]);
    if (!d || liters === null) continue;
    out.push({
      rowIndex: i + 1, ts: d.getTime(), date: Utilities.formatDate(d, tz, "yyyy-MM-dd HH:mm"),
      liters: liters, amount: toNumber_(r[2]), supplier: str_(r[3]), remarks: str_(r[4]), addedBy: str_(r[5])
    });
  }
  return out.sort(function (a, b) { return a.ts - b.ts || a.rowIndex - b.rowIndex; });
}

/**
 * Tank balance: starts at the first delivery; each delivery adds, each refuel (merged group) dated
 * on/after that first delivery subtracts. Each refuel row gets `tankAfter`, each delivery `balanceAfter`.
 */
function tankSummary_(refills, refuels) {
  const base = { enabled: refills.length > 0, balance: null, totalIn: 0, totalOut: 0, startTs: null,
                 lowLiters: TANK_LOW_LITERS, refills: [] };
  if (!refills.length) return base;
  const start = refills[0].ts;
  const events = refills.map(function (r) { return { ts: r.ts, kind: 0, ref: r }; });
  refuels.forEach(function (e) {
    if (e.ts !== null && e.ts >= start && e.liters > 0) events.push({ ts: e.ts, kind: 1, ref: e });
  });
  events.sort(function (a, b) { return a.ts - b.ts || a.kind - b.kind; });
  let bal = 0;
  events.forEach(function (ev) {
    if (ev.kind === 0) { bal += ev.ref.liters; base.totalIn += ev.ref.liters; ev.ref.balanceAfter = Math.round(bal * 100) / 100; }
    else { bal -= ev.ref.liters; base.totalOut += ev.ref.liters; ev.ref.tankAfter = Math.round(bal * 100) / 100; }
  });
  base.balance = Math.round(bal * 100) / 100;
  base.totalIn = Math.round(base.totalIn * 100) / 100;
  base.totalOut = Math.round(base.totalOut * 100) / 100;
  base.startTs = start;
  base.refills = refills.slice().reverse();   // newest first
  return base;
}

/** Logs a delivery into the fuel tank (Fuel tab → "Fuel Tank Refill"). */
function addTankRefill(token, payload) {
  const s = requireSession_(token, FUEL_ROLES);
  try {
    payload = payload || {};
    const date = parseDateTime_(payload.date);
    const liters = toNumber_(payload.liters);
    const amount = str_(payload.amount) === "" ? "" : toNumber_(payload.amount);
    if (!date) return { success: false, message: "Please pick the delivery date and time." };
    if (date.getTime() > Date.now() + 5 * 60 * 1000) return { success: false, message: "Delivery date cannot be in the future." };
    if (liters === null || liters <= 0) return { success: false, message: "Liters must be more than 0." };
    if (amount === null || amount < 0) return { success: false, message: "Amount must be a number." };

    return withLock_(function () {
      const ss = getSpreadsheet_();
      let sheet = ss.getSheetByName(TANK_SHEET_NAME);
      if (!sheet) {
        sheet = ss.insertSheet(TANK_SHEET_NAME);
        sheet.appendRow(TANK_HEADERS);
        sheet.setFrozenRows(1);
      }
      sheet.appendRow([date, liters, amount, str_(payload.supplier).toUpperCase(), str_(payload.remarks).toUpperCase(), s.email, new Date()]);
      const row = sheet.getLastRow();
      sheet.getRange(row, 1).setNumberFormat("dd/MM/yyyy HH:mm");
      sheet.getRange(row, 7).setNumberFormat("dd/MM/yyyy HH:mm:ss");
      SpreadsheetApp.flush();
      invalidateDashboard_(["tank", "fuel"]);
      return { success: true, message: liters + " L added to the fuel tank." };
    });
  } catch (err) {
    console.error("addTankRefill", err);
    return { success: false, message: err.message };
  }
}

/** Removes a mistaken delivery (a copy goes to the FUEL DELETED sheet). */
function deleteTankRefill(token, rowIndex, expectedLiters) {
  const s = requireSession_(token, FUEL_ROLES);
  try {
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };
    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, TANK_SHEET_NAME);
      if (rowIndex > sheet.getLastRow()) return { success: false, message: "Entry not found. Please refresh." };
      const current = sheet.getRange(rowIndex, 1, 1, TANK_HEADERS.length).getValues()[0];
      if (toNumber_(current[1]) !== Number(expectedLiters)) {
        return { success: false, message: "The FUEL TANK sheet changed. Please wait for the refresh and try again." };
      }
      let bin = ss.getSheetByName(FUEL_DELETED_SHEET_NAME);
      if (!bin) {
        bin = ss.insertSheet(FUEL_DELETED_SHEET_NAME);
        bin.appendRow(["DELETED AT", "DELETED BY", "FROM ROW"]);
      }
      bin.appendRow([new Date(), s.email, TANK_SHEET_NAME + " row " + rowIndex].concat(current));
      sheet.deleteRow(rowIndex);
      SpreadsheetApp.flush();
      invalidateDashboard_(["tank", "fuel"]);
      return { success: true, message: "Tank delivery removed (a copy was kept in \"" + FUEL_DELETED_SHEET_NAME + "\")." };
    });
  } catch (err) {
    console.error("deleteTankRefill", err);
    return { success: false, message: err.message };
  }
}

// ---------- Fuel: edit / delete one sheet entry ----------

const FUEL_DELETED_SHEET_NAME = "FUEL DELETED";

/** Confirms row `rowIndex` is still the entry the admin opened (guards against sorting/edits meanwhile). */
function fuelRowMatches_(row, cols, expected) {
  if (!expected) return false;
  const plateOk = cols.plate < 0 || plateKey_(row[cols.plate]) === str_(expected.plateKey);
  const odoNow = cols.odometer >= 0 ? toNumber_(row[cols.odometer]) : null;
  const odoOk = cols.odometer < 0 || (expected.odometer === null || expected.odometer === undefined
    ? odoNow === null : odoNow === Number(expected.odometer));
  return plateOk && odoOk;
}

/** "2026-10-05T21:20" or "2026-10-05 21:20" or "2026-10-05" -> Date (local time) */
function parseDateTime_(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(str_(v));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
}

function updateFuelEntry(token, rowIndex, expected, payload) {
  requireSession_(token, FUEL_ROLES);
  try {
    const values = (payload && payload.values) || {};
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), FUEL_SHEET_NAME);
      if (rowIndex > sheet.getLastRow()) return { success: false, message: "Entry not found. Please refresh." };
      const lastCol = sheet.getLastColumn();
      const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      const current = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
      const cols = fuelCols_(headers);
      if (!fuelRowMatches_(current, cols, expected)) {
        return { success: false, message: "The FUEL sheet changed (sorted or edited). Please wait for the refresh and try again." };
      }

      const changes = [];
      for (let c = 1; c <= lastCol; c++) {
        if (!Object.prototype.hasOwnProperty.call(values, String(c))) continue;
        const i = c - 1, raw = str_(values[c]);
        let v;
        if (i === cols.date || current[i] instanceof Date) {
          // never blank the refuel date: that used to happen when the date had no time part
          if (!raw && i === cols.date) return { success: false, message: headers[i] + " is required." };
          v = raw ? parseDateTime_(raw) : "";
          if (raw && !v) return { success: false, message: headers[i] + ": please pick a valid date and time." };
        } else if (i === cols.liters || i === cols.odometer || i === cols.amount || i === cols.price) {
          v = raw === "" ? "" : toNumber_(raw);
          if (raw !== "" && v === null) return { success: false, message: headers[i] + " must be a number." };
          if (v !== "" && v < 0) return { success: false, message: headers[i] + " cannot be negative." };
        } else if (i === cols.plate) {
          v = raw.toUpperCase();
          if (!v) return { success: false, message: "Plate is required." };
        } else {
          v = raw;
        }
        changes.push([c, v]);
      }

      let written = 0;
      changes.forEach(function (ch) {
        const col = ch[0], v = ch[1], before = current[col - 1];
        const same = (before instanceof Date && v instanceof Date) ? before.getTime() === v.getTime() : cellText_(before) === cellText_(v);
        if (same) return;
        const cell = sheet.getRange(rowIndex, col);
        cell.setValue(v);
        if (v instanceof Date) cell.setNumberFormat("dd/MM/yyyy HH:mm:ss");
        written++;
      });
      SpreadsheetApp.flush();
      invalidateDashboard_(["fuel"]);
      return { success: true, message: written ? "Refuel entry updated." : "No changes to save." };
    });
  } catch (err) {
    console.error("updateFuelEntry", err);
    return { success: false, message: err.message };
  }
}

function deleteFuelEntry(token, rowIndex, expected) {
  const s = requireSession_(token, FUEL_ROLES);
  try {
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, FUEL_SHEET_NAME);
      if (rowIndex > sheet.getLastRow()) return { success: false, message: "Entry not found. Please refresh." };
      const lastCol = sheet.getLastColumn();
      const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      const current = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
      if (!fuelRowMatches_(current, fuelCols_(headers), expected)) {
        return { success: false, message: "The FUEL sheet changed (sorted or edited). Please wait for the refresh and try again." };
      }

      // keep a copy so a mistaken delete can be restored
      let bin = ss.getSheetByName(FUEL_DELETED_SHEET_NAME);
      if (!bin) {
        bin = ss.insertSheet(FUEL_DELETED_SHEET_NAME);
        bin.appendRow(["DELETED AT", "DELETED BY", "FROM ROW"].concat(headers));
      }
      bin.appendRow([new Date(), s.email, rowIndex].concat(current));

      sheet.deleteRow(rowIndex);
      SpreadsheetApp.flush();
      invalidateDashboard_(["fuel"]);
      return { success: true, message: "Refuel entry removed (a copy was kept in \"" + FUEL_DELETED_SHEET_NAME + "\")." };
    });
  } catch (err) {
    console.error("deleteFuelEntry", err);
    return { success: false, message: err.message };
  }
}

/** Every truck on the PLATE sheet, with all of its columns (labelled by row-1 headers). */
function readPlates_(ss) {
  const sheet = getSheet_(ss, PLATE_SHEET_NAME);
  const data = readRows_(sheet, Math.max(COLS.PLATE, sheet.getLastColumn()));
  if (data.length === 0) return { headers: [], list: [] };

  const headers = data[0].map(function (h, c) {
    return str_(h) || (c === 0 ? "PLATE NUMBER" : c === 1 ? "DESIGNATION" : "COLUMN " + (c + 1));
  });
  const idx = {};
  PLATE_DETAIL_FIELDS.forEach(function (f) {
    idx[f.key] = data[0].findIndex(function (h) { return f.pattern.test(str_(h)); });
  });
  const pick = function (r, key) { return idx[key] >= 0 ? str_(r[idx[key]]) : ""; };

  const seen = {};
  const list = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const plate = str_(r[0]).toUpperCase();
    if (!plate || seen[plateKey_(plate)]) continue;
    seen[plateKey_(plate)] = true;
    list.push({
      rowIndex: i + 1,
      plate: plate,
      designation: str_(r[1]),
      make: pick(r, "make"),
      displacement: pick(r, "displacement"),
      unit: pick(r, "unit"),
      yearModel: pick(r, "yearModel"),
      tankCapacity: pick(r, "tankCapacity"),
      values: r.map(function (v) { return v instanceof Date ? fmtDate_(v) : str_(v); })
    });
  }
  list.sort(function (a, b) { return a.plate < b.plate ? -1 : a.plate > b.plate ? 1 : 0; });
  return { headers: headers, list: list };
}

/**
 * Describes the Add Manpower form, built from the MANPOWER sheet's row-1 titles so it always
 * matches the sheet: A = name, B = position, H = photo, K = status (set to Active automatically),
 * the HIRING DATE column is its own required field, timestamp-type columns are filled automatically.
 */
function manpowerFormFields_(headerRow) {
  const fields = [];
  for (let c = 0; c < headerRow.length; c++) {
    const title = str_(headerRow[c]);
    if (c === 10 || HIRE_DATE_PATTERN.test(title)) continue;           // status / hiring date
    if (c > 1 && (MP_QR_PATTERN.test(title) || MP_ID_PATTERN.test(title) || MP_IDBACK_PATTERN.test(title))) continue; // made by "Create ID"
    if (!title && c > 1) continue;                                    // untitled column
    let type = "text";
    if (c === 0) type = "name";
    else if (c === 1) type = "position";
    else if (c === 7 || /photo|picture|image|^pic$/i.test(title)) type = "photo";
    else if (/time\s*stamp|date\s*added|created|encoded\s*by|added\s*by/i.test(title)) type = "auto";
    else if (MP_IDNO_PATTERN.test(title)) type = "empid";             // Employee ID: assigned automatically
    else if (/status/i.test(title)) type = "auto";
    else if (/e-?mail/i.test(title)) type = "email";
    else if (/date|birth|bday/i.test(title)) type = "date";
    else if (MP_DETAIL_COLS[1].pattern.test(title)) type = "text";   // emergency contact PERSON (name)
    else if (MP_DETAIL_COLS[3].pattern.test(title)) type = "dispatcher";
    else if (MP_DETAIL_COLS[4].pattern.test(title)) type = "company";
    else if (MP_DETAIL_COLS[5].pattern.test(title)) type = "url";
    else if (MP_DETAIL_COLS[6].pattern.test(title)) type = "signature";
    else if (/contact|phone|mobile|cell/i.test(title)) type = "tel";
    fields.push({ col: c + 1, label: title || (c === 0 ? "Name" : "Position"), type: type });
  }
  // the home address box sits right after the contact / email boxes, wherever its sheet column is
  const ai = fields.findIndex(function (f) { return MP_DETAIL_COLS[0].pattern.test(f.label); });
  if (ai >= 0) {
    const addr = fields.splice(ai, 1)[0];
    let at = -1;
    fields.forEach(function (f, i) { if (f.type === "email" || f.type === "tel" && !/emergency/i.test(f.label)) at = i; });
    fields.splice(at >= 0 ? at + 1 : Math.min(2, fields.length), 0, addr);
  }
  return fields;
}

/** Adds the ADDRESS / EMERGENCY CONTACT headers to the MANPOWER sheet if they are missing (once). */
function ensureManpowerDetailCols_(sheet, headerRow) {
  const missing = MP_DETAIL_COLS.filter(function (d) { return !headerRow.some(function (h) { return d.pattern.test(str_(h)); }); });
  if (!missing.length) return false;
  withLock_(function () {
    missing.forEach(function (d) { ensureHeaderCol_(sheet, d.pattern, d.title, COLS.MANPOWER_LIST); });
    SpreadsheetApp.flush();
  });
  return true;
}

function readManpowerList_(ss) {
  const sheet = getSheet_(ss, MANPOWER_LIST_SHEET_NAME);
  let data = readRows_(sheet, Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn()));
  if (data.length === 0) return { headers: [], list: [], formFields: [] };
  try {
    if (ensureManpowerDetailCols_(sheet, data[0])) data = readRows_(sheet, Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn()));
  } catch (err) { console.error("ensureManpowerDetailCols_", err); }   // busy: try again on the next read
  const idBackIdx = data[0].findIndex(function (h, c) { return c > 1 && MP_IDBACK_PATTERN.test(str_(h)); });
  const idNoIdx = data[0].findIndex(function (h) { return MP_IDNO_PATTERN.test(str_(h)); });
  const contactIdx = data[0].findIndex(function (h) { return /contact|phone|mobile|cell/i.test(str_(h)) && !/emergency/i.test(str_(h)); });
  const detailIdx = {};
  MP_DETAIL_COLS.forEach(function (d) { detailIdx[d.key] = data[0].findIndex(function (h) { return d.pattern.test(str_(h)); }); });
  const hireIdx = data[0].findIndex(function (h) { return HIRE_DATE_PATTERN.test(str_(h)); });
  const qrIdx = data[0].findIndex(function (h, c) { return c > 1 && MP_QR_PATTERN.test(str_(h)); });
  const idIdx = data[0].findIndex(function (h, c) { return c > 1 && MP_ID_PATTERN.test(str_(h)) && !MP_IDBACK_PATTERN.test(str_(h)); });
  const emailIdx = data[0].findIndex(function (h) { return /e-?mail/i.test(str_(h)); });

  const defaults = ["Name", "Position", "Contact", "Field 4", "Field 5", "Field 6"];
  const headers = defaults.map(function (d, c) { return str_(data[0][c]) || d; });

  const list = [], inactive = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const name = str_(r[0]);
    const status = str_(r[10]) || "Active"; // Col K
    if (name && status.toLowerCase() === "inactive") inactive.push(name);
    if (!name || status.toLowerCase() === "inactive") continue;
    list.push({
      rowIndex: i + 1,
      colA: name,
      colB: str_(r[1]),
      colC: str_(r[2]),
      colD: str_(r[3]),
      colE: str_(r[4]),
      colF: str_(r[5]),
      photo: str_(r[7]), // Col H
      status: status,
      hireDate: hireIdx >= 0 ? fmtDate_(r[hireIdx]) : "",
      qr: qrIdx >= 0 ? str_(r[qrIdx]) : "",
      digitalId: idIdx >= 0 ? str_(r[idIdx]) : "",
      digitalIdBack: idBackIdx >= 0 ? str_(r[idBackIdx]) : "",
      idNumber: idNoIdx >= 0 ? str_(r[idNoIdx]) : "",
      contact: contactIdx >= 0 ? str_(r[contactIdx]) : "",
      address: detailIdx.address >= 0 ? str_(r[detailIdx.address]) : "",
      emergencyName: detailIdx.emergencyName >= 0 ? str_(r[detailIdx.emergencyName]) : "",
      emergencyNumber: detailIdx.emergencyNumber >= 0 ? str_(r[detailIdx.emergencyNumber]) : "",
      dispatcher: detailIdx.dispatcher >= 0 ? str_(r[detailIdx.dispatcher]).toLowerCase() : "",
      company: detailIdx.company >= 0 ? str_(r[detailIdx.company]).toUpperCase() : "",
      facebook: detailIdx.facebook >= 0 ? str_(r[detailIdx.facebook]) : "",
      signature: detailIdx.signature >= 0 ? str_(r[detailIdx.signature]) : "",
      email: emailIdx >= 0 ? str_(r[emailIdx]) : "",
      values: r.map(function (v) { return v instanceof Date ? fmtDate_(v) : str_(v); })
    });
  }
  return { headers: headers, list: list, inactive: inactive, formFields: manpowerFormFields_(data[0]) };
}


// ==========================================
// 5. VISITOR & MANPOWER UPDATES
// ==========================================

function updateVisitorStatus(token, rowIndex, expectedName, decision) {
  const s = requireSession_(token);
  try {
    if (VISITOR_DECISIONS.indexOf(decision) === -1) return { success: false, message: "Invalid decision." };
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), VISITOR_STATUS_SHEET_NAME);
      if (rowIndex > sheet.getLastRow() || str_(sheet.getRange(rowIndex, 2).getValue()) !== str_(expectedName)) {
        return { success: false, message: "The visitor list changed (sorted or edited). Please wait for the refresh and try again." };
      }
      sheet.getRange(rowIndex, 8, 1, 2).setValues([[decision, s.email]]);
      SpreadsheetApp.flush();
      invalidateDashboard_([]);
      return { success: true, message: "Visitor status updated." };
    });
  } catch (err) {
    console.error("updateVisitorStatus", err);
    return { success: false, message: err.message };
  }
}

/** Adds a new employee to the MANPOWER sheet from the dashboard's Add Manpower popup. */
function addManpower(token, payload) {
  const s = requireSession_(token, HR_ROLES);
  try {
    payload = payload || {};
    const values = payload.values || {};
    const hireDate = parseIsoDate_(payload.hireDate);
    if (!hireDate) return { success: false, message: "Hiring date is required." };
    if (hireDate.getTime() > Date.now()) return { success: false, message: "Hiring date cannot be in the future." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
      const lastCol = Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn());
      const data = readRows_(sheet, lastCol);
      const fields = manpowerFormFields_(data[0] || []);

      const name = str_(values[1]).toUpperCase();
      const position = str_(values[2]).toUpperCase();
      if (!name) return { success: false, message: "Name is required." };
      if (!position) return { success: false, message: "Position is required." };
      for (let i = 1; i < data.length; i++) {
        if (str_(data[i][0]).toUpperCase() === name && str_(data[i][10]).toLowerCase() !== "inactive") {
          return { success: false, message: name + " is already in the active manpower list." };
        }
      }

      const hireCol = ensureHeaderCol_(sheet, HIRE_DATE_PATTERN, HIRE_DATE_TITLE, COLS.MANPOWER_LIST);
      const row = new Array(Math.max(lastCol, hireCol, 11)).fill("");
      let photoFailed = false;

      fields.forEach(function (f) {
        const raw = values[f.col];
        let v = "";
        if (f.type === "auto") {
          v = /status/i.test(f.label) ? "Active" : (/by/i.test(f.label) ? s.email : new Date());
        } else if (f.type === "photo") {
          if (payload.photoData) {
            v = savePhoto_(payload.photoData, payload.photoMimeType, name + ".jpg");
            photoFailed = !v;
          }
        } else if (f.type === "signature") {
          v = payload.signatureData ? savePhoto_(payload.signatureData, "image/png", name + " - E-SIGNATURE.png", ID_FOLDER_ID || PHOTO_FOLDER_ID) : "";
          if (payload.signatureData && !v) photoFailed = true;
        } else if (f.type === "url") {
          v = normalizeUrl_(raw);
        } else if (f.type === "date") {
          v = parseIsoDate_(raw) || "";
        } else if (f.type === "email" || f.type === "dispatcher") {
          v = str_(raw);
        } else {
          v = str_(raw).toUpperCase();
        }
        row[f.col - 1] = v;
      });
      row[0] = name;
      row[1] = position;
      row[10] = "Active";                 // Col K
      row[hireCol - 1] = hireDate;
      // Employee ID: next number of the person's company (2C-0001 / TALA-0001)
      const idIdx = empIdCol_(sheet, data[0]);
      while (row.length <= idIdx) row.push("");
      const coField = fields.filter(function (f) { return f.type === "company"; })[0];
      if (!str_(row[idIdx])) row[idIdx] = nextEmployeeId_(data, idIdx, coField ? row[coField.col - 1] : "");

      sheet.appendRow(row);
      const newRow = sheet.getLastRow();
      sheet.getRange(newRow, hireCol).setNumberFormat("yyyy-mm-dd");
      SpreadsheetApp.flush();
      invalidateDashboard_(["mplist"]);
      // the page uses rowIndex to create the QR code / digital ID and send the welcome email next
      auditLog_(MANPOWER_LOG_SHEET_NAME, name, "ADDED", "", position, s);
      return { success: true, photoFailed: photoFailed, rowIndex: newRow, name: name, message: name + " added to manpower." };
    });
  } catch (err) {
    console.error("addManpower", err);
    return { success: false, message: err.message };
  }
}

/** Cell value as comparable text (dates as yyyy-MM-dd). */
function cellText_(v) {
  return v instanceof Date ? fmtDate_(v) : str_(v);
}

/**
 * Writes only the cells that changed, so formulas or values in untouched columns stay as they are.
 * `changes` is a list of [column, value].
 */
function writeChangedCells_(sheet, rowIndex, currentRow, changes) {
  let written = 0;
  changes.forEach(function (ch) {
    const col = ch[0], v = ch[1];
    if (cellText_(currentRow[col - 1]) === cellText_(v)) return;
    const cell = sheet.getRange(rowIndex, col);
    cell.setValue(v);
    if (v instanceof Date) cell.setNumberFormat("yyyy-mm-dd");
    written++;
  });
  return written;
}

/** Edits an existing employee on the MANPOWER sheet (same fields as the Add Manpower popup). */
function updateManpower(token, rowIndex, expectedName, payload) {
  const s = requireSession_(token, HR_ROLES);
  try {
    payload = payload || {};
    const values = payload.values || {};
    const has = function (col) { return Object.prototype.hasOwnProperty.call(values, String(col)); };
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    let hireDate = null;
    if (payload.hireDate) {
      hireDate = parseIsoDate_(payload.hireDate);
      if (!hireDate) return { success: false, message: "Please pick a valid hiring date." };
      if (hireDate.getTime() > Date.now()) return { success: false, message: "Hiring date cannot be in the future." };
    }

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
      const lastCol = Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn());
      const data = readRows_(sheet, lastCol);
      const current = data[rowIndex - 1];
      if (!current || str_(current[0]) !== str_(expectedName)) {
        return { success: false, message: "The manpower list changed (sorted or edited). Please wait for the refresh and try again." };
      }

      const name = has(1) ? str_(values[1]).toUpperCase() : str_(current[0]);
      const position = has(2) ? str_(values[2]).toUpperCase() : str_(current[1]);
      if (!name) return { success: false, message: "Name is required." };
      if (!position) return { success: false, message: "Position is required." };
      for (let i = 1; i < data.length; i++) {
        if (i !== rowIndex - 1 && str_(data[i][0]).toUpperCase() === name && str_(data[i][10]).toLowerCase() !== "inactive") {
          return { success: false, message: name + " is already in the active manpower list." };
        }
      }

      const changes = [];
      let photoFailed = false;
      manpowerFormFields_(data[0]).forEach(function (f) {
        if (f.type === "auto" || f.type === "empid") return;   // the Employee ID is never edited here
        if (f.type === "photo") {
          if (payload.photoData) {
            const url = savePhoto_(payload.photoData, payload.photoMimeType, name + ".jpg");
            if (url) changes.push([f.col, url]); else photoFailed = true;
          }
          return;
        }
        if (f.type === "signature") {
          if (payload.signatureData) {
            const url = savePhoto_(payload.signatureData, "image/png", name + " - E-SIGNATURE.png", ID_FOLDER_ID || PHOTO_FOLDER_ID);
            if (url) changes.push([f.col, url]); else photoFailed = true;
          }
          return;
        }
        if (!has(f.col)) return;
        const raw = values[f.col];
        let v;
        if (f.type === "date") v = parseIsoDate_(raw) || "";
        else if (f.type === "url") v = normalizeUrl_(raw);
        else if (f.type === "email" || f.type === "dispatcher") v = str_(raw).toLowerCase();
        else v = str_(raw).toUpperCase();
        changes.push([f.col, v]);
      });
      if (hireDate) {
        changes.push([ensureHeaderCol_(sheet, HIRE_DATE_PATTERN, HIRE_DATE_TITLE, COLS.MANPOWER_LIST), hireDate]);
      }

      // History: which fields changed (before → after)
      const show = function (v) { return v instanceof Date ? fmtDate_(v) : str_(v); };
      const diffs = changes.filter(function (c) { return show(current[c[0] - 1]) !== show(c[1]); }).map(function (c) {
        const label = str_(data[0][c[0] - 1]) || ("COLUMN " + c[0]);
        const isLink = /^https?:/i.test(show(c[1])) && /photo|signature|id|qr/i.test(label);
        return [label.toUpperCase(), isLink ? (show(current[c[0] - 1]) ? "(old file)" : "") : show(current[c[0] - 1]), isLink ? "(new file uploaded)" : show(c[1])];
      });
      const written = writeChangedCells_(sheet, rowIndex, current, changes);
      SpreadsheetApp.flush();
      diffs.forEach(function (d) { auditLog_(MANPOWER_LOG_SHEET_NAME, name, d[0], d[1], d[2], s); });
      invalidateDashboard_(["mplist"]);
      return { success: true, photoFailed: photoFailed, message: written ? name + " updated." : "No changes to save." };
    });
  } catch (err) {
    console.error("updateManpower", err);
    return { success: false, message: err.message };
  }
}

/** Edits a truck on the PLATE sheet. The plate number (column A) is not editable. */
/**
 * Edits a truck from the Fleet popup. payload.values = { columnNumber: text } for existing PLATE columns;
 * payload.details = { designation, make, displacement, unit, yearModel } for the truck details (a missing
 * MAKE / DISPLACEMENT / UNIT / YEAR MODEL header is added the first time a value is saved).
 * ADMIN may edit every column except the plate; MAINTENANCE only DESIGNATION, MAKE, UNIT,
 * DISPLACEMENT and YEAR MODEL.
 */
function updateTruck(token, rowIndex, expectedPlate, payload) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    const isAdmin = ADMIN_ROLES.indexOf(str_(s.account).toLowerCase()) !== -1;
    const values = Object.assign({}, (payload && payload.values) || {});
    const details = (payload && payload.details) || {};
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), PLATE_SHEET_NAME);
      if (rowIndex > sheet.getLastRow()) return { success: false, message: "Truck not found. Please refresh." };
      const plateCell = str_(sheet.getRange(rowIndex, 1).getValue()).toUpperCase();
      if (plateCell !== str_(expectedPlate).toUpperCase()) {
        return { success: false, message: "The truck list changed (sorted or edited). Please wait for the refresh and try again." };
      }

      // details by name -> column numbers (designation is column B)
      const editable = { 2: true };
      if (Object.prototype.hasOwnProperty.call(details, "designation")) values[2] = details.designation;
      PLATE_DETAIL_FIELDS.forEach(function (f) {
        let col = findHeaderCol_(sheet, f.pattern);
        const has = Object.prototype.hasOwnProperty.call(details, f.key);
        if (!col && has && str_(details[f.key])) col = ensureHeaderCol_(sheet, f.pattern, f.title, COLS.PLATE);
        if (!col) return;
        editable[col] = true;
        if (has) values[col] = details[f.key];
      });

      const lastCol = Math.max(COLS.PLATE, sheet.getLastColumn());
      const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      const current = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];

      const changes = [];
      for (let c = 2; c <= lastCol; c++) {
        if (!Object.prototype.hasOwnProperty.call(values, String(c))) continue;
        if (!isAdmin && !editable[c]) continue;   // maintenance: truck details only
        const title = str_(headers[c - 1]);
        let v = str_(values[c]).toUpperCase();
        if (c === 2 && !v) return { success: false, message: "Designation is required." };
        if (/^year\s*model$/i.test(title) && v) {
          const y = Number(v);
          if (!/^\d{4}$/.test(v) || y < 1950 || y > new Date().getFullYear() + 1) {
            return { success: false, message: "Year model must be a 4-digit year (e.g. 2023)." };
          }
          v = y;
        } else if (current[c - 1] instanceof Date && v) {
          v = parseIsoDate_(v) || v;
        }
        changes.push([c, v]);
      }

      const show = function (v) { return v instanceof Date ? fmtDate_(v) : str_(v); };
      const diffs = changes.filter(function (c) { return show(current[c[0] - 1]) !== show(c[1]); });
      const written = writeChangedCells_(sheet, rowIndex, current, changes);
      SpreadsheetApp.flush();
      diffs.forEach(function (c) { auditLog_(TRUCK_LOG_SHEET_NAME, plateCell, (str_(headers[c[0] - 1]) || "COLUMN " + c[0]).toUpperCase(), show(current[c[0] - 1]), show(c[1]), s); });
      invalidateDashboard_(["plates"]);
      return { success: true, message: written ? plateCell + " updated." : "No changes to save." };
    });
  } catch (err) {
    console.error("updateTruck", err);
    return { success: false, message: err.message };
  }
}

/** Sets the hiring date (yyyy-MM-dd) from the employee popup. */
/**
 * Truck Assignment → DISPATCHER column (Admin, Maintenance). Saves the Dispatcher user in charge of a driver
 * on the driver's MANPOWER row (DISPATCHER column), so "My drivers" and the stored-by-dispatcher counter use it.
 * dispatcherEmail "" = no dispatcher.
 */
function setDriverDispatcher(token, driverName, dispatcherEmail) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    const name = str_(driverName), email = str_(dispatcherEmail).toLowerCase();
    if (!name) return { success: false, message: "No driver on this truck." };
    const ss = getSpreadsheet_();
    const dispatchers = readDispatchers_(ss);
    const disp = dispatchers.filter(function (d) { return d.email === email; })[0];
    if (email && !disp) return { success: false, message: "That Dispatcher user was not found. Please refresh and try again." };
    return withLock_(function () {
      const sheet = getSheet_(ss, MANPOWER_LIST_SHEET_NAME);
      const last = sheet.getLastRow();
      if (last < 2) return { success: false, message: name + " is not in the Manpower List." };
      const rows = sheet.getRange(1, 1, last, Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn())).getValues();
      const key = name.toLowerCase().replace(/\s+/g, " ");
      const hits = [];
      for (let i = 1; i < rows.length; i++) {
        if (str_(rows[i][0]).toLowerCase().replace(/\s+/g, " ") === key) hits.push({ row: i + 1, active: str_(rows[i][10]).toLowerCase() !== "inactive" });
      }
      const live = hits.filter(function (h) { return h.active; });
      const hit = live.length === 1 ? live[0] : (!live.length && hits.length === 1 ? hits[0] : null);
      if (!hit) return { success: false, message: hits.length ? "More than one " + name + " in the Manpower List. Please set the dispatcher in Manpower List." : name + " is not in the Manpower List. Add the driver there first." };
      const d = MP_DETAIL_COLS.filter(function (x) { return x.key === "dispatcher"; })[0];
      const col = ensureHeaderCol_(sheet, d.pattern, d.title, COLS.MANPOWER_LIST);
      const before = str_(sheet.getRange(hit.row, col).getValue());
      sheet.getRange(hit.row, col).setValue(email);
      logSheet_(ss, "DISPATCHER LOG", ["DATE", "DRIVER", "BEFORE", "AFTER", "BY"])
        .appendRow([new Date(), name, before, email, s.nickname ? s.nickname + " (" + s.email + ")" : s.email]);
      SpreadsheetApp.flush();
      invalidateDashboard_(["mplist"]);
      return { success: true, dispatcher: email, message: name + (email ? " → " + (disp.nickname || email) : ": dispatcher removed") + "." };
    });
  } catch (err) {
    console.error("setDriverDispatcher", err);
    return { success: false, message: "Error saving dispatcher: " + err.message };
  }
}

function updateManpowerHireDate(token, rowIndex, expectedName, dateStr) {
  requireSession_(token, HR_ROLES);
  try {
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str_(dateStr));
    if (!m) return { success: false, message: "Please pick a valid date." };
    const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (date.getTime() > Date.now()) return { success: false, message: "Hiring date cannot be in the future." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
      if (rowIndex > sheet.getLastRow() || str_(sheet.getRange(rowIndex, 1).getValue()) !== str_(expectedName)) {
        return { success: false, message: "The manpower list changed (sorted or edited). Please wait for the refresh and try again." };
      }
      const col = ensureHeaderCol_(sheet, HIRE_DATE_PATTERN, HIRE_DATE_TITLE, COLS.MANPOWER_LIST);
      sheet.getRange(rowIndex, col).setValue(date).setNumberFormat("yyyy-mm-dd");
      SpreadsheetApp.flush();
      invalidateDashboard_(["mplist"]);
      return { success: true, hireDate: m[0] };
    });
  } catch (err) {
    console.error("updateManpowerHireDate", err);
    return { success: false, message: err.message };
  }
}

function updateManpowerStatus(token, rowIndex, expectedName) {
  const s = requireSession_(token, HR_ROLES);
  try {
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
      if (rowIndex > sheet.getLastRow() || str_(sheet.getRange(rowIndex, 1).getValue()) !== str_(expectedName)) {
        return { success: false, message: "The manpower list changed (sorted or edited). Please wait for the refresh and try again." };
      }
      sheet.getRange(rowIndex, 11).setValue("Inactive"); // Col K
      SpreadsheetApp.flush();
      auditLog_(MANPOWER_LOG_SHEET_NAME, expectedName, "STATUS", "Active", "Inactive", s);
      invalidateDashboard_(["mplist"]);
      return { success: true, message: "Status updated." };
    });
  } catch (err) {
    console.error("updateManpowerStatus", err);
    return { success: false, message: err.message };
  }
}

// ---------- Manpower: QR code, digital ID, welcome email ----------
// The page draws the QR code and the ID card (canvas) and sends them here as base64 images.

/** The employee's current photo as base64, so the page can draw it on the ID card. */
/** The employee's photo (column H) — or, with kind "signature", the E-SIGNATURE image — as base64, for drawing the ID. */
function getManpowerPhoto(token, rowIndex, expectedName, kind) {
  requireSession_(token, HR_ROLES);
  try {
    const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2) || rowIndex > sheet.getLastRow()) return { success: false, message: "Employee not found. Please refresh." };
    const lastCol = Math.max(8, sheet.getLastColumn());
    const row = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
    if (str_(row[0]) !== str_(expectedName)) return { success: false, message: "The manpower list changed. Please wait for the refresh and try again." };
    let col = 7;
    if (kind === "signature") {
      const head = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      col = head.findIndex(function (h) { return MP_DETAIL_COLS[6].pattern.test(str_(h)); });
      if (col < 0) return { success: true, data: "" };
    }
    if (!str_(row[col])) return { success: true, data: "" };
    const id = driveFileId_(row[col]);
    if (!id) return { success: true, data: "", failed: true, message: "the link on file is not a Google Drive file" };
    const blob = driveBlob_(id);
    return { success: true, data: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() };
  } catch (err) {
    console.error("getManpowerPhoto", err);
    // "failed": the picture is on file but Drive did not send it; the ID maker tries again instead of drawing the ID without it
    return { success: true, data: "", failed: true, message: "Google Drive did not send it: " + str_(err && err.message || err).slice(0, 120) };
  }
}

/** Reads a Drive file, with one more try after a short pause (Drive sometimes fails for a moment). */
function driveBlob_(id) {
  try { return DriveApp.getFileById(id).getBlob(); }
  catch (e) { Utilities.sleep(600); return DriveApp.getFileById(id).getBlob(); }
}

/**
 * One saved digital ID picture of an employee, exactly as the dashboard shows it, for the PDF of all IDs.
 * side "front" = DIGITAL ID column, "back" = ID BACK column. data "" = no saved picture.
 */
function getSavedIdImage(token, rowIndex, expectedName, side) {
  requireSession_(token, HR_ROLES);
  try {
    const sheet = getSheet_(getSpreadsheet_(), MANPOWER_LIST_SHEET_NAME);
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2) || rowIndex > sheet.getLastRow()) return { success: false, message: "Employee not found. Please refresh." };
    const lastCol = sheet.getLastColumn();
    const head = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const row = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
    if (str_(row[0]) !== str_(expectedName)) return { success: false, message: "The manpower list changed. Please wait for the refresh and try again." };
    const col = head.findIndex(function (h, c) {
      const t = str_(h);
      return c > 1 && (side === "back" ? MP_IDBACK_PATTERN.test(t) : (MP_ID_PATTERN.test(t) && !MP_IDBACK_PATTERN.test(t)));
    });
    const id = col >= 0 ? driveFileId_(row[col]) : "";
    if (!id) return { success: true, data: "" };
    const blob = driveBlob_(id);
    return { success: true, data: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() };
  } catch (err) {
    console.error("getSavedIdImage", err);
    return { success: true, data: "", failed: true, message: str_(err && err.message || err).slice(0, 120) };
  }
}

/**
 * Saves the QR code + digital ID images to Drive, writes their links on the MANPOWER row
 * (QR CODE / DIGITAL ID columns, added if missing) and, when asked, emails the welcome message
 * with both attached. Old QR/ID files of the same employee are moved to the trash.
 * payload: { qrData, idData (base64 PNG/JPEG), sendEmail }
 */
function saveManpowerCredentials(token, rowIndex, expectedName, payload) {
  const s = requireSession_(token, HR_ROLES);
  try {
    payload = payload || {};
    rowIndex = Number(rowIndex);
    if (!(rowIndex >= 2)) return { success: false, message: "Invalid row." };
    if (!payload.qrData || !payload.idData) return { success: false, message: "QR code or ID image is missing." };

    const ss = getSpreadsheet_();
    const sheet = getSheet_(ss, MANPOWER_LIST_SHEET_NAME);
    const lastCol = Math.max(COLS.MANPOWER_LIST, sheet.getLastColumn());
    if (rowIndex > sheet.getLastRow()) return { success: false, message: "Employee not found. Please refresh." };
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const row = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
    const name = str_(row[0]);
    if (name !== str_(expectedName)) {
      return { success: false, message: "The manpower list changed (sorted or edited). Please wait for the refresh and try again." };
    }

    const folder = ID_FOLDER_ID || PHOTO_FOLDER_ID;
    const qrUrl = savePhoto_(payload.qrData, "image/png", name + " - QR CODE.png", folder);
    const idUrl = savePhoto_(payload.idData, "image/jpeg", name + " - DIGITAL ID.jpg", folder);
    const backUrl = payload.idBackData ? savePhoto_(payload.idBackData, "image/jpeg", name + " - ID BACK.jpg", folder) : "";
    if (!qrUrl || !idUrl || (payload.idBackData && !backUrl)) return { success: false, message: "Could not save the QR code / ID to Google Drive." };

    const oldFiles = [];
    withLock_(function () {
      const qrCol = ensureHeaderCol_(sheet, MP_QR_PATTERN, MP_QR_TITLE, COLS.MANPOWER_LIST);
      const idCol = ensureHeaderCol_(sheet, MP_ID_PATTERN, MP_ID_TITLE, COLS.MANPOWER_LIST);
      const pairs = [[qrCol, qrUrl], [idCol, idUrl]];
      if (backUrl) pairs.push([ensureHeaderCol_(sheet, MP_IDBACK_PATTERN, MP_IDBACK_TITLE, COLS.MANPOWER_LIST), backUrl]);
      if (str_(sheet.getRange(rowIndex, 1).getValue()) !== name) throw new Error("The manpower list changed. Please try again.");
      pairs.forEach(function (p) {
        const cell = sheet.getRange(rowIndex, p[0]);
        const old = driveFileId_(cell.getValue());
        if (old) oldFiles.push(old);
        cell.setValue(p[1]);
      });
      SpreadsheetApp.flush();
    });
    oldFiles.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* not ours / already gone */ } });
    invalidateDashboard_(["mplist"]);

    const result = { success: true, qrUrl: qrUrl, idUrl: idUrl, idBackUrl: backUrl, emailed: false, emailTo: "" };
    if (payload.sendEmail) {
      const emailIdx = headers.findIndex(function (h) { return /e-?mail/i.test(str_(h)); });
      const email = emailIdx >= 0 ? str_(row[emailIdx]) : "";
      if (!email || !isValidEmail_(email)) {
        result.emailNote = "No valid email on the MANPOWER sheet, so no welcome email was sent.";
      } else {
        try {
          const hireIdx = headers.findIndex(function (h) { return HIRE_DATE_PATTERN.test(str_(h)); });
          const coIdx = headers.findIndex(function (h) { return MP_DETAIL_COLS[4].pattern.test(str_(h)); });
          const how = sendManpowerWelcome_(email, name, str_(row[1]), hireIdx >= 0 ? fmtDate_(row[hireIdx]) : "", payload.qrData, payload.idData, payload.idBackData,
                               coIdx >= 0 ? str_(row[coIdx]).toUpperCase() : "", s);
          result.emailed = true;
          result.emailTo = email;
          result.emailFrom = how;
        } catch (mailErr) {
          console.error("sendManpowerWelcome_", mailErr);
          result.emailNote = "The welcome email could not be sent: " + mailErr.message;
        }
      }
    }
    return result;
  } catch (err) {
    console.error("saveManpowerCredentials", err);
    return { success: false, message: err.message };
  }
}

/**
 * Sends a message on behalf of the logged-in portal user (s).
 * Apps Script can only send through the Google account that deployed the script, so:
 *  - if the user's email IS that account, or is one of its Gmail "Send mail as" addresses,
 *    the email goes out FROM the user's address;
 *  - otherwise it goes out with the user's name as the sender, replies go to the user,
 *    and the user gets a copy (CC).
 * Returns a short note saying which way it was sent.
 */
function sendMailAs_(s, msg, brandName) {
  const who = str_(s && s.email).trim().toLowerCase();
  const nick = str_(s && s.nickname).trim();
  const label = (nick || who.split("@")[0] || "2C Trucking") + (brandName ? " · " + brandName : "");
  if (!who || !isValidEmail_(who)) { MailApp.sendEmail(Object.assign({}, msg, { name: brandName || "2C Trucking" })); return ""; }
  let own = "";
  try { own = str_(Session.getEffectiveUser().getEmail()).toLowerCase(); } catch (e) { own = ""; }
  if (who === own) { MailApp.sendEmail(Object.assign({}, msg, { name: label })); return "from " + who; }
  let aliases = [];
  try { aliases = GmailApp.getAliases().map(function (a) { return str_(a).toLowerCase(); }); } catch (e) { aliases = []; }
  if (aliases.indexOf(who) !== -1) {
    const opts = { from: who, name: label, replyTo: who, htmlBody: msg.htmlBody };
    if (msg.inlineImages) opts.inlineImages = msg.inlineImages;
    if (msg.attachments) opts.attachments = msg.attachments;
    if (msg.cc) opts.cc = msg.cc;
    GmailApp.sendEmail(msg.to, msg.subject, msg.body || "", opts);
    return "from " + who;
  }
  const cc = str_(msg.cc) ? msg.cc + "," + who : who;
  MailApp.sendEmail(Object.assign({}, msg, { name: label, replyTo: who, cc: cc }));
  return "as " + label + " (replies go to " + who + ", copy sent to " + who + ")";
}

function sendManpowerWelcome_(email, name, position, hireDate, qrBase64, idBase64, idBackBase64, company, s) {
  const brand = /TALA/i.test(str_(company)) ? COMPANY_BRAND_["TALA CARGO SOLUTIONS"] : COMPANY_BRAND_["2C TRUCKING"];
  const qr = Utilities.newBlob(Utilities.base64Decode(qrBase64), "image/png", name + " - QR CODE.png");
  const id = Utilities.newBlob(Utilities.base64Decode(idBase64), "image/jpeg", name + " - DIGITAL ID.jpg");
  const back = idBackBase64 ? Utilities.newBlob(Utilities.base64Decode(idBackBase64), "image/jpeg", name + " - ID BACK.jpg") : null;
  const plain = "Welcome to " + brand.name + ", " + name + "!\n\n" +
    "Position: " + position + (hireDate ? "\nHiring date: " + hireDate : "") + "\n\n" +
    "Your digital ID and personal QR code are attached. Show the QR code at the gate when you time in and out.\n\n" + brand.name;
  const html =
    "<div style='font-family:Arial,Helvetica,sans-serif;max-width:540px;margin:0 auto;border:1px solid #D3D8DF;border-radius:12px;overflow:hidden;background:#ffffff'>" +
      "<div style='background:#15181E;border-bottom:4px solid #D92B26;padding:20px 24px;color:#ffffff'>" +
        "<div style='font-size:12px;letter-spacing:3px;color:#AEB6C2'>" + htmlEsc_(brand.label) + "</div>" +
        "<div style='font-size:22px;font-weight:800;letter-spacing:1px;margin-top:4px'>WELCOME TO THE TEAM</div>" +
      "</div>" +
      "<div style='padding:24px;color:#1B1E24;line-height:1.6'>" +
        "<p style='margin-top:0'>Hi <b>" + htmlEsc_(name) + "</b>, welcome aboard!</p>" +
        "<table style='width:100%;background:#EEF0F3;border-radius:8px;padding:12px;font-size:14px'>" +
          "<tr><td style='color:#6B7280;width:150px'>Position</td><td><b>" + htmlEsc_(position) + "</b></td></tr>" +
          (hireDate ? "<tr><td style='color:#6B7280'>Hiring date</td><td><b>" + htmlEsc_(hireDate) + "</b></td></tr>" : "") +
        "</table>" +
        "<p>Here is your <b>digital ID</b>. Your personal <b>QR code</b> is attached &mdash; show it at the gate when you time in and out.</p>" +
        "<p style='text-align:center'><img src='cid:digitalid' alt='Digital ID' style='max-width:300px;width:100%;border-radius:10px;border:1px solid #D3D8DF'>" +
          (back ? " <img src='cid:idback' alt='Digital ID (back)' style='max-width:300px;width:100%;border-radius:10px;border:1px solid #D3D8DF'>" : "") + "</p>" +
        "<p style='text-align:center'><img src='cid:qrcode' alt='QR code' style='width:180px;height:180px'></p>" +
        "<p style='font-size:13px;color:#6B7280'>Keep this email. If you lose your ID, ask the office for a new copy.</p>" +
      "</div>" +
    "</div>";
  return sendMailAs_(s, {
    to: email, subject: "Welcome to " + brand.name + ", " + name + "!", body: plain, htmlBody: html,
    inlineImages: back ? { digitalid: id, idback: back, qrcode: qr } : { digitalid: id, qrcode: qr },
    attachments: back ? [id, back, qr] : [id, qr]
  }, brand.name);
}


// ==========================================
// 6. TRUCKS & ASSIGNMENTS
// ==========================================

function availablePlates_(ss, assignments) {
  const sheet = ss.getSheetByName(PLATE_SHEET_NAME);
  if (!sheet) return [];
  const taken = {};
  assignments.forEach(function (a) { taken[plateKey_(a.plateNumber)] = true; });

  const seen = {};
  const out = [];
  const data = readRows_(sheet, COLS.PLATE);
  for (let i = 1; i < data.length; i++) {
    const plate = str_(data[i][0]).toUpperCase();
    const designation = str_(data[i][1]).toLowerCase();
    // Every truck except the excluded designations. (This used to accept only "2C" / blank, so a truck
    // with any other designation — e.g. TRAILER TRUCK — never came back after its driver was removed.)
    if (plate && UNASSIGNABLE_DESIGNATIONS.indexOf(designation) === -1 && !taken[plateKey_(plate)] && !seen[plateKey_(plate)]) {
      seen[plateKey_(plate)] = true;
      out.push(plate);
    }
  }
  return out.sort();
}

/** "Rogelio Betonio Jr ." / "ROGELIO BETONIO JR" / "Cañete" ~ "CANETE": compares names, ignoring case, dots, spaces and accents. */
function nameKey_(v) {
  return str_(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function availableDrivers_(ss, assignments) {
  const sheet = ss.getSheetByName(MANPOWER_LIST_SHEET_NAME);
  if (!sheet) return [];
  const taken = {};
  assignments.forEach(function (a) { taken[nameKey_(a.driverName)] = true; });

  const seen = {};
  const out = [];
  const data = readRows_(sheet, COLS.MANPOWER_LIST);
  for (let i = 1; i < data.length; i++) {
    const name = str_(data[i][0]);
    const position = str_(data[i][1]).toLowerCase();
    const status = str_(data[i][10]).toLowerCase();
    const key = nameKey_(name);
    if (name && TRAILER_DRIVER_PATTERN.test(position) && status !== "inactive" && !taken[key] && !seen[key]) {
      seen[key] = true;
      out.push(name);
    }
  }
  return out.sort();
}

function getAssignmentOptions(token) {
  requireSession_(token, MAINT_ROLES);   // admin + maintenance (Truck Assignment tab)
  const ss = getSpreadsheet_();
  const log = readAssignmentLog_(ss);
  const drivers = availableDrivers_(ss, log.current);
  const prev = formerDrivers_(ss, log, drivers);
  return { plates: availablePlates_(ss, log.current), drivers: drivers, former: prev.former, unlisted: prev.unlisted };
}

/**
 * Drivers who drove a truck before and are free now. Taking a driver off a truck must not make them
 * disappear, so:
 *   former   — not on the MANPOWER sheet at all (e.g. assigned before they were registered): still selectable
 *   unlisted — on MANPOWER but marked Inactive or with another position: shown with the reason (last 30 days)
 * A removal followed within 10 minutes by someone else getting the same truck is a name correction
 * ("Junard B. Polestico" -> "JUNARD POLESTICO") and is skipped.
 */
function formerDrivers_(ss, log, drivers) {
  const mp = {};
  const sheet = ss.getSheetByName(MANPOWER_LIST_SHEET_NAME);
  if (sheet) readRows_(sheet, COLS.MANPOWER_LIST).slice(1).forEach(function (r) {
    if (str_(r[0])) mp[nameKey_(r[0])] = { name: str_(r[0]), position: str_(r[1]), status: str_(r[10]) };
  });
  const skip = {};
  log.current.forEach(function (a) { skip[nameKey_(a.driverName)] = true; });
  drivers.forEach(function (d) { skip[nameKey_(d)] = true; });

  const since = Date.now() - 30 * 86400000;
  const former = {}, unlisted = {};
  log.history.forEach(function (h) {            // newest first
    const key = nameKey_(h.driver);
    if (!h.to || skip[key] || former[key] || unlisted[key]) return;
    const corrected = log.history.some(function (o) {
      return o !== h && plateKey_(o.plate) === plateKey_(h.plate) && o.from !== null && o.from >= h.to && o.from - h.to <= 10 * 60000;
    });
    if (corrected) return;
    const m = mp[key];
    if (!m) { former[key] = h.driver; return; }
    if (h.to < since) return;
    const reason = /inactive/i.test(m.status) ? "marked Inactive on the MANPOWER sheet"
      : "position on the MANPOWER sheet is \"" + (m.position || "blank") + "\", not TRAILER DRIVER";
    unlisted[key] = { name: h.driver, plate: h.plate, removed: h.to, reason: reason };
  });
  return {
    former: Object.keys(former).map(function (k) { return former[k]; }).sort(),
    unlisted: Object.keys(unlisted).map(function (k) { return unlisted[k]; })
  };
}

function saveTruckAssignment(token, formData) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    const plate = str_(formData && formData.plateNumber).toUpperCase();
    const driver = str_(formData && formData.driverName);
    if (!plate || !driver) return { success: false, message: "Plate and driver are both required." };

    return withLock_(function () {
      const ss = getSpreadsheet_();
      const log = readAssignmentLog_(ss);
      const assignments = log.current;
      if (availablePlates_(ss, assignments).indexOf(plate) === -1) {
        return { success: false, message: plate + " is no longer available. Reopen the form to refresh the list." };
      }
      const free = availableDrivers_(ss, assignments);
      const driverOk = free.concat(formerDrivers_(ss, log, free).former).some(function (d) { return nameKey_(d) === nameKey_(driver); });
      if (!driverOk) {
        return { success: false, message: driver + " is no longer available. Reopen the form to refresh the list." };
      }

      let sheet = ss.getSheetByName(TRUCK_ASSIGN_SHEET_NAME);
      if (!sheet) {
        sheet = ss.insertSheet(TRUCK_ASSIGN_SHEET_NAME);
        sheet.appendRow(["Timestamp", "Driver Name", "Plate Number", "Action", "Assigned By"]);
      }
      sheet.appendRow([new Date(), driver, plate, "ASSIGN", s.email]);
      SpreadsheetApp.flush();
      invalidateDashboard_(["assign"]);
      return { success: true, message: "Truck assigned successfully!" };
    });
  } catch (err) {
    console.error("saveTruckAssignment", err);
    return { success: false, message: err.message };
  }
}

function removeTruckAssignment(token, driverName, plateNumber) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    const driver = str_(driverName);
    const plate = str_(plateNumber).toUpperCase();

    return withLock_(function () {
      const ss = getSpreadsheet_();
      const current = readAssignments_(ss).some(function (a) {
        return a.driverName.toLowerCase() === driver.toLowerCase() && plateKey_(a.plateNumber) === plateKey_(plate);
      });
      if (!current) return { success: false, message: "That assignment no longer exists." };

      getSheet_(ss, TRUCK_ASSIGN_SHEET_NAME).appendRow([new Date(), driver, plate, "REMOVE", s.email]);
      SpreadsheetApp.flush();
      invalidateDashboard_(["assign"]);
      return { success: true, message: "Assignment removed successfully!" };
    });
  } catch (err) {
    console.error("removeTruckAssignment", err);
    return { success: false, message: err.message };
  }
}

function addTruck(token, formObject) {
  requireSession_(token);
  try {
    const plate = str_(formObject && formObject.plateNumber).toUpperCase();
    if (!plate) return { success: false, message: "Plate number cannot be empty." };
    const designation = str_(formObject.designation).toUpperCase();
    if (!designation) return { success: false, message: "Designation is required." };

    const details = {};
    for (let f = 0; f < PLATE_DETAIL_FIELDS.length; f++) {
      const field = PLATE_DETAIL_FIELDS[f];
      details[field.key] = str_(formObject[field.key]).toUpperCase();
      if (!details[field.key] && !field.optional) return { success: false, message: field.title + " is required." };
    }
    const year = Number(details.yearModel);
    if (!/^\d{4}$/.test(details.yearModel) || year < 1950 || year > new Date().getFullYear() + 1) {
      return { success: false, message: "Year model must be a 4-digit year (e.g. 2023)." };
    }

    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), PLATE_SHEET_NAME);
      const data = readRows_(sheet, COLS.PLATE);
      for (let i = 1; i < data.length; i++) {
        if (plateKey_(data[i][0]) === plateKey_(plate)) {
          return { success: false, message: "Plate number " + plate + " already exists!" };
        }
      }

      if (!str_(sheet.getRange(1, 2).getValue())) sheet.getRange(1, 2).setValue("DESIGNATION");
      const row = [plate, designation]; // column B = designation
      PLATE_DETAIL_FIELDS.forEach(function (field) {
        const col = ensureHeaderCol_(sheet, field.pattern, field.title, COLS.PLATE);
        while (row.length < col) row.push("");
        row[col - 1] = field.key === "yearModel" ? year : details[field.key];
      });
      sheet.appendRow(row);
      SpreadsheetApp.flush();
      invalidateDashboard_(["plates"]);
      return { success: true, message: "Truck successfully added to database!" };
    });
  } catch (err) {
    console.error("addTruck", err);
    return { success: false, message: "Server error: " + err.message };
  }
}

/** Gate movement logger. Not used by Index.html — delete it if no other page calls it. */
function processForm(token, formObject) {
  requireSession_(token);
  try {
    const plate = str_(formObject && formObject.plateNumber).toUpperCase();
    if (!plate) return { success: false, message: "Plate number is required." };

    const row = [
      new Date(),
      plate,
      str_(formObject.driver),
      str_(formObject.location) || "Main Gate",
      (str_(formObject.gateAction) || "ENTRY").toUpperCase(),
      str_(formObject.cargoStatus) || "Empty",
      "", "", "",
      str_(formObject.keysStatus) || "NOT SURRENDERED",
      "",
      str_(formObject.keyReceiver) || "-"
    ];
    getSheet_(getSpreadsheet_(), FLEET_SHEET_NAME).appendRow(row);
    invalidateDashboard_();
    return { success: true, message: "Fleet movement for " + plate + " logged successfully!" };
  } catch (err) {
    console.error("processForm", err);
    return { success: false, message: "Error processing fleet form: " + err.message };
  }
}


// ==========================================
// 7. USER MANAGEMENT
// ==========================================

// ---------- Users tab (admin): list / edit role & nickname / reset password / remove ----------

const USERS_DELETED_SHEET_NAME = "USERNAME DELETED";

/** Every USERNAME row except passwords. Columns: A email · C account · D portal · E added by · F nickname · G photo. */
/** HR may not create, change, reset or remove Admin accounts (no way to give themselves Admin). */
function isHrSession_(s) { return str_(s && s.account).toLowerCase() === "hr"; }
const HR_NO_ADMIN_MSG_ = "Only an Admin can change Admin accounts.";

function listUsers(token) {
  const s = requireSession_(token, USER_ROLES);
  try {
    const rows = readRows_(getSheet_(getSpreadsheet_(), USERS_SHEET_NAME), COLS.USERS);
    const users = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!str_(r[0])) continue;
      users.push({ rowIndex: i + 1, email: str_(r[0]), account: str_(r[2]), portal: str_(r[3]), addedBy: str_(r[4]),
                   nickname: str_(r[5]), photo: str_(r[6]), hashed: str_(r[1]).indexOf("sha256$") === 0, admin: isAdminType_(r[2]) });
    }
    const custom = userTypeList_();
    const all = ACCOUNT_TYPES.concat(custom.map(function (t) { return t.name; }));
    const types = isHrSession_(s) ? all.filter(function (a) { return !isAdminType_(a); }) : all;
    return { success: true, users: users, accountTypes: types, customTypes: custom, canManageAdmins: !isHrSession_(s) };
  } catch (err) {
    console.error("listUsers", err);
    return { success: false, message: err.message };
  }
}

/** The USERNAME row, re-checked by email (the sheet may have been sorted since the page loaded). */
function userRowChecked_(sheet, rowIndex, expectedEmail) {
  rowIndex = Number(rowIndex);
  if (!(rowIndex >= 2) || rowIndex > sheet.getLastRow()) return null;
  const row = sheet.getRange(rowIndex, 1, 1, COLS.USERS).getValues()[0];
  return str_(row[0]).toLowerCase() === str_(expectedEmail).toLowerCase() ? row : null;
}

/** Ends every open session of this user (checked in requireSession_). */
function revokeUserSessions_(email) {
  email = str_(email).toLowerCase();
  const now = Date.now();
  CacheService.getScriptCache().put("revoked_" + email, String(now), 600);
  try {
    const props = PropertiesService.getScriptProperties();
    let map = {};
    try { map = JSON.parse(props.getProperty("REVOKED") || "{}"); } catch (e) { map = {}; }
    Object.keys(map).forEach(function (k) { if (now - map[k] > (SESSION_IDLE_HOURS + 1) * 3600e3) delete map[k]; });   // older than any live session
    map[email] = now;
    props.setProperty("REVOKED", JSON.stringify(map));
  } catch (err) { console.error("revokeUserSessions_", err); }
}

function adminCount_(sheet) {
  return readRows_(sheet, COLS.USERS).slice(1).filter(function (r) { return str_(r[0]) && str_(r[2]).toLowerCase() === "admin"; }).length;
}

/** Changes a user's account type and/or nickname. A changed account type signs that user out (next renewal). */
function updateUser(token, rowIndex, expectedEmail, payload) {
  const s = requireSession_(token, USER_ROLES);
  try {
    payload = payload || {};
    const picked = resolveType_(payload.account);
    if (!picked) return { success: false, message: "Please select a valid account type." };
    const account = picked.name;
    const nickname = str_(payload.nickname).slice(0, 60);
    return withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
      const row = userRowChecked_(sheet, rowIndex, expectedEmail);
      if (!row) return { success: false, message: "The user list changed. Please refresh and try again." };
      const wasAdmin = str_(row[2]).toLowerCase() === "admin";
      if (isHrSession_(s) && (isAdminType_(row[2]) || picked.base === "admin")) return { success: false, message: HR_NO_ADMIN_MSG_ };
      if (isHrSession_(s) && str_(row[0]).toLowerCase() === str_(s.email).toLowerCase() && str_(row[2]).toLowerCase() !== account.toLowerCase())
        return { success: false, message: "You can't change your own account type." };
      if (wasAdmin && account.toLowerCase() !== "admin") {
        if (str_(row[0]).toLowerCase() === str_(s.email).toLowerCase()) return { success: false, message: "You can't remove your own Admin access." };
        if (adminCount_(sheet) <= 1) return { success: false, message: "This is the last Admin account. Make someone else Admin first." };
      }
      const site = PORTAL_SITES[picked.base] || PORTAL_SITES.admin;
      sheet.getRange(Number(rowIndex), 3, 1, 2).setValues([[account, site.url]]);   // C account · D portal link
      sheet.getRange(Number(rowIndex), 6).setValue(nickname);                     // F nickname
      SpreadsheetApp.flush();
      if (str_(row[2]).toLowerCase() !== account.toLowerCase()) revokeUserSessions_(row[0]);   // sign in again with the new role
      if (str_(row[2]) !== account) auditLog_(USER_LOG_SHEET_NAME, row[0], "ROLE", row[2], account, s);
      if (str_(row[5]) !== nickname) auditLog_(USER_LOG_SHEET_NAME, row[0], "NICKNAME", row[5], nickname, s);
      invalidateDashboard_(["users"]);
      return { success: true, message: str_(row[0]) + " updated." };
    });
  } catch (err) {
    console.error("updateUser", err);
    return { success: false, message: err.message };
  }
}

/** Sets a new random password and emails it to the user (their open sessions end). */
function resetUserPassword(token, rowIndex, expectedEmail) {
  const s = requireSession_(token, USER_ROLES);
  try {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    let temp = "";
    for (let i = 0; i < 10; i++) temp += chars.charAt(Math.floor(Math.random() * chars.length));
    const info = withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
      const row = userRowChecked_(sheet, rowIndex, expectedEmail);
      if (!row) return null;
      if (isHrSession_(s) && isAdminType_(row[2])) return { denied: true };
      sheet.getRange(Number(rowIndex), 2).setValue(passwordForStorage_(temp));
      setMustChange_(sheet, Number(rowIndex), true);   // they must pick their own password at the next login
      SpreadsheetApp.flush();
      revokeUserSessions_(row[0]);
      auditLog_(USER_LOG_SHEET_NAME, row[0], "PASSWORD RESET", "", "temporary password emailed", s);
      return { email: str_(row[0]), account: str_(row[2]), portal: str_(row[3]) };
    });
    if (!info) return { success: false, message: "The user list changed. Please refresh and try again." };
    if (info.denied) return { success: false, message: HR_NO_ADMIN_MSG_ };
    CacheService.getScriptCache().remove("loginfail_" + info.email.toLowerCase());
    let emailed = false, mailError = "";
    if (isValidEmail_(info.email)) {
      try {
        MailApp.sendEmail({
          to: info.email, subject: "Your 2C Trucking portal password was reset",
          body: "Hello,\n\n" + (isHrSession_(s) ? "HR" : "An administrator") + " reset your password for the " + info.account + " portal.\n\nNew password: " + temp +
                "\nPortal: " + (info.portal || (PORTAL_SITES[(resolveType_(info.account) || {}).base] || PORTAL_SITES.admin).url) +
                "\n\nYou will be asked to choose your own password when you sign in.\n\n2C Trucking Operations"
        });
        emailed = true;
      } catch (e) { mailError = e.message; }
    }
    return { success: true, emailed: emailed, password: emailed ? "" : temp,
             message: emailed ? "New password emailed to " + info.email + "." : "Password reset. Email could not be sent (" + (mailError || "no email") + ") — give the user this password: " + temp };
  } catch (err) {
    console.error("resetUserPassword", err);
    return { success: false, message: err.message };
  }
}

/** Removes a user (copied without the password to USERNAME DELETED first). */
function deleteUser(token, rowIndex, expectedEmail) {
  const s = requireSession_(token, USER_ROLES);
  try {
    return withLock_(function () {
      const ss = getSpreadsheet_();
      const sheet = getSheet_(ss, USERS_SHEET_NAME);
      const row = userRowChecked_(sheet, rowIndex, expectedEmail);
      if (!row) return { success: false, message: "The user list changed. Please refresh and try again." };
      if (str_(row[0]).toLowerCase() === str_(s.email).toLowerCase()) return { success: false, message: "You can't remove your own account." };
      if (isHrSession_(s) && isAdminType_(row[2])) return { success: false, message: HR_NO_ADMIN_MSG_ };
      if (str_(row[2]).toLowerCase() === "admin" && adminCount_(sheet) <= 1) return { success: false, message: "This is the last Admin account." };
      const log = logSheet_(ss, USERS_DELETED_SHEET_NAME, ["EMAIL", "ACCOUNT", "PORTAL", "ADDED BY", "NICKNAME", "PHOTO", "DELETED AT", "DELETED BY"]);
      log.appendRow([row[0], row[2], row[3], row[4], row[5], row[6], new Date(), s.email]);
      sheet.deleteRow(Number(rowIndex));
      SpreadsheetApp.flush();
      revokeUserSessions_(row[0]);
      invalidateDashboard_(["users"]);
      return { success: true, message: str_(row[0]) + " removed." };
    });
  } catch (err) {
    console.error("deleteUser", err);
    return { success: false, message: err.message };
  }
}

function addUser(token, payload) {
  const s = requireSession_(token, USER_ROLES);
  try {
    payload = payload || {};
    const email = str_(payload.email);
    const emailLower = email.toLowerCase();
    const password = str_(payload.password);
    const picked = resolveType_(payload.account);
    const account = picked ? picked.name : "";
    const nickname = str_(payload.nickname);

    if (!isValidEmail_(email)) return { result: "error", message: "Please enter a valid email address." };
    if (password.length < MIN_PASSWORD_LENGTH) {
      return { result: "error", message: "Password must be at least " + MIN_PASSWORD_LENGTH + " characters." };
    }
    if (!account) return { result: "error", message: "Please select a valid account type." };
    if (isHrSession_(s) && picked.base === "admin") return { result: "error", message: "Only an Admin can create Admin accounts." };

    const site = PORTAL_SITES[picked.base] || PORTAL_SITES.admin;
    const portalLink = site.url;

    const result = withLock_(function () {
      const sheet = getSheet_(getSpreadsheet_(), USERS_SHEET_NAME);
      if (findUserRow_(sheet, emailLower)) return { result: "error", message: "User with this email already exists." };

      let photoUrl = "";
      if (payload.photoData) {
        const mime = str_(payload.photoMimeType) || "image/jpeg";
        if (mime.indexOf("image/") !== 0) return { result: "error", message: "Photo must be an image file." };
        photoUrl = savePhoto_(payload.photoData, mime, str_(payload.photoName) || emailLower + ".jpg");
      }

      sheet.appendRow([email, passwordForStorage_(password), account, portalLink, s.email, nickname, photoUrl]);
      setMustChange_(sheet, sheet.getLastRow(), true);   // first login: choose your own password
      SpreadsheetApp.flush();
      auditLog_(USER_LOG_SHEET_NAME, email, "ADDED", "", account + (nickname ? " · " + nickname : ""), s);
      invalidateDashboard_(["users"]);
      return { result: "success", photoFailed: !!payload.photoData && !photoUrl };
    });
    if (result.result !== "success") return result;

    // Give the new user view access to their portal's Google Site.
    let siteShared = false;
    if (site.fileId) {
      try {
        DriveApp.getFileById(site.fileId).addViewer(email);
        siteShared = true;
      } catch (shareErr) {
        console.error("addUser site sharing", shareErr);
      }
    }

    // The account already exists at this point, so a mail failure must not be reported as "not created".
    try {
      sendWelcomeEmail_(email, password, account, portalLink);
      result.emailed = true;
    } catch (mailErr) {
      console.error("addUser welcome email", mailErr);
      result.emailed = false;
      result.emailError = mailErr.message;
    }
    result.siteShared = siteShared;
    return result;
  } catch (err) {
    console.error("addUser", err);
    return { result: "error", message: err.message };
  }
}

// ==========================================
// EMAIL REPORTS, ALERTS & TALA AUTO-IMPORT
// ==========================================
// Admin → Records & Setup → Email Reports: recipients (sheet EMAIL REPORTS, one tick per report),
// limits and the TALA sender. Two time triggers (turned on from that screen) do the work:
//   runHourlyChecks   — alerts (each truck / container / repair is reported once) + TALA Gmail import
//   runMorningSummary — the daily summary at the chosen hour (script time zone)

const EMAIL_REPORTS_SHEET_NAME = "EMAIL REPORTS";
const REPORT_TYPES = [
  { key: "summary", title: "MORNING SUMMARY", label: "Morning summary" },
  { key: "longstay", title: "LONG STAY", label: "Truck inside too long" },
  { key: "repair", title: "REPAIR TOO LONG", label: "Repair / pending parts too long" },
  { key: "storage", title: "STORAGE LIMIT", label: "Stored by 2C near the limit" },
  { key: "lct", title: "LCT EXPIRING", label: "TALA LCT expiring soon" },
  { key: "talaimport", title: "TALA IMPORT", label: "TALA reports imported" },
  { key: "docs", title: "DOCUMENTS EXPIRING", label: "Licenses / registration / insurance expiring" },
  { key: "fuel", title: "FUEL ALERTS", label: "Unusual refuels" },
  { key: "pm", title: "MAINTENANCE DUE", label: "Scheduled maintenance due / overdue" }
];
const ALERT_DEFAULTS = { longStayDays: 7, repairDays: 3, storagePct: 90, lctHours: 24, summaryHour: 7, talaSender: "", talaSubject: "",
                         docDays: 30,            // documents: warn this many days before expiry
                         fuelMaxLiters: 400,     // one refuel above this many liters is flagged (0 = off)
                         fuelMaxKm: 3000,        // odometer jump between two refuels above this is flagged (0 = off)
                         fuelMinHours: 6,        // two refuels of the same truck closer than this are flagged (0 = off)
                         pmWarnDays: 7,          // scheduled maintenance: "due soon" this many days before the date
                         pmWarnKm: 500 };        // ... or this many km before the odometer target
const ALERT_HANDLERS = ["runHourlyChecks", "runMorningSummary"];
const TALA_IMPORT_LABEL = "2C TALA IMPORTED";

function alertSettings_() {
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty("ALERT_SETTINGS") || "{}"); } catch (e) { saved = {}; }
  return Object.assign({}, ALERT_DEFAULTS, saved);
}

function recipientsSheet_(ss) {
  const want = ["EMAIL", "NAME"].concat(REPORT_TYPES.map(function (t) { return t.title; })).concat(["ACTIVE"]);
  const sh = logSheet_(ss, EMAIL_REPORTS_SHEET_NAME, want);
  // a sheet made by an older version has fewer report columns: move every column to its place by title
  const lastCol = Math.max(sh.getLastColumn(), 1), lastRow = Math.max(sh.getLastRow(), 1);
  const data = sh.getRange(1, 1, lastRow, lastCol).getValues();
  const have = data[0].map(function (x) { return str_(x).toUpperCase(); });
  if (want.every(function (t, i) { return have[i] === t; })) return sh;
  const out = data.map(function (r, ri) {
    return want.map(function (t, i) {
      if (ri === 0) return t;
      const j = i < 2 ? i : have.indexOf(t);
      return j >= 0 ? r[j] : "";
    });
  });
  sh.getRange(1, 1, lastRow, lastCol).clearContent();
  if (sh.getMaxColumns() < want.length) sh.insertColumnsAfter(sh.getMaxColumns(), want.length - sh.getMaxColumns());
  sh.getRange(1, 1, out.length, want.length).setValues(out);
  sh.getRange(1, 1, 1, want.length).setFontWeight("bold");
  return sh;
}
const yes_ = function (v) { return v === true || /^(yes|y|true|1|✓|x)$/i.test(str_(v)); };

/** [{ email, name, active, reports: { summary: true, ... } }] — columns found by title, so the sheet can be edited by hand. */
function readRecipients_(ss) {
  const sh = recipientsSheet_(ss);
  if (sh.getLastRow() < 2) return [];
  const data = sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), 2 + REPORT_TYPES.length + 1)).getValues();
  const h = data[0].map(function (x) { return str_(x).toUpperCase(); });
  return data.slice(1).filter(function (r) { return str_(r[0]); }).map(function (r) {
    const reports = {};
    REPORT_TYPES.forEach(function (t) { const i = h.indexOf(t.title); reports[t.key] = i >= 0 && yes_(r[i]); });
    const ai = h.indexOf("ACTIVE");
    return { email: str_(r[0]).toLowerCase(), name: str_(r[1]), active: ai < 0 || str_(r[ai]) === "" || yes_(r[ai]), reports: reports };
  });
}

function recipientsFor_(ss, key) {
  return readRecipients_(ss).filter(function (r) { return r.active && r.reports[key] && isValidEmail_(r.email); }).map(function (r) { return r.email; });
}

function alertTriggers_() {
  const out = {};
  ScriptApp.getProjectTriggers().forEach(function (t) { if (ALERT_HANDLERS.indexOf(t.getHandlerFunction()) !== -1) out[t.getHandlerFunction()] = true; });
  return out;
}

function emailReportsState_() {
  const ss = getSpreadsheet_(), props = PropertiesService.getScriptProperties();
  let quota = null;
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { /* not authorized yet */ }
  let trig = {}, setupNeeded = false;
  try { trig = alertTriggers_(); } catch (e) { setupNeeded = true; }
  if (quota === null) setupNeeded = true;
  return {
    success: true, settings: alertSettings_(), recipients: readRecipients_(ss), reportTypes: REPORT_TYPES,
    on: !!(trig.runHourlyChecks && trig.runMorningSummary), quota: quota, setupNeeded: setupNeeded,
    lastHourly: Number(props.getProperty("ALERT_LAST_HOURLY") || 0), lastSummary: Number(props.getProperty("ALERT_LAST_SUMMARY") || 0),
    lastImport: props.getProperty("TALA_LAST_IMPORT") || ""
  };
}

/** Admin: settings, recipients and whether the scheduled emails are on. */
function getEmailReportSettings(token) {
  requireSession_(token);
  try { return emailReportsState_(); } catch (err) { console.error("getEmailReportSettings", err); return { success: false, message: err.message }; }
}

/** Admin: save recipients (rewrites the EMAIL REPORTS sheet) and the limits / TALA sender. */
function saveEmailReportSettings(token, payload) {
  const s = requireSession_(token);
  try {
    payload = payload || {};
    const st = Object.assign({}, alertSettings_(), payload.settings || {});
    const num = function (v, lo, hi, d) { v = Number(v); return v >= lo && v <= hi ? Math.round(v * 10) / 10 : d; };
    const clean = {
      longStayDays: num(st.longStayDays, 1, 60, ALERT_DEFAULTS.longStayDays), repairDays: num(st.repairDays, 1, 60, ALERT_DEFAULTS.repairDays),
      storagePct: num(st.storagePct, 10, 100, ALERT_DEFAULTS.storagePct), lctHours: num(st.lctHours, 1, 168, ALERT_DEFAULTS.lctHours),
      summaryHour: Math.floor(num(st.summaryHour, 0, 23, ALERT_DEFAULTS.summaryHour)),
      talaSender: str_(st.talaSender).trim().toLowerCase().slice(0, 200), talaSubject: str_(st.talaSubject).trim().slice(0, 120),
      docDays: Math.floor(num(st.docDays, 1, 180, ALERT_DEFAULTS.docDays)),
      fuelMaxLiters: num(st.fuelMaxLiters, 0, 5000, ALERT_DEFAULTS.fuelMaxLiters), fuelMaxKm: num(st.fuelMaxKm, 0, 50000, ALERT_DEFAULTS.fuelMaxKm),
      fuelMinHours: num(st.fuelMinHours, 0, 168, ALERT_DEFAULTS.fuelMinHours),
      pmWarnDays: Math.floor(num(st.pmWarnDays, 0, 90, ALERT_DEFAULTS.pmWarnDays)), pmWarnKm: Math.floor(num(st.pmWarnKm, 0, 10000, ALERT_DEFAULTS.pmWarnKm))
    };
    if (clean.talaSender && !clean.talaSender.split(/[\s,;]+/).every(isValidEmail_)) return { success: false, message: "The TALA sender must be an email address (several can be separated by commas)." };
    const list = Array.isArray(payload.recipients) ? payload.recipients : [];
    const rows = [], seen = {};
    for (let i = 0; i < list.length; i++) {
      const r = list[i] || {}, email = str_(r.email).trim().toLowerCase();
      if (!email) continue;
      if (!isValidEmail_(email)) return { success: false, message: email + " is not a valid email address." };
      if (seen[email]) continue;
      seen[email] = true;
      rows.push([email, str_(r.name).slice(0, 80)].concat(REPORT_TYPES.map(function (t) { return r.reports && r.reports[t.key] ? "YES" : ""; })).concat([r.active === false ? "NO" : "YES"]));
    }
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = recipientsSheet_(ss);
      const width = 2 + REPORT_TYPES.length + 1;
      if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(width, sh.getLastColumn())).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, width).setValues(rows);
      PropertiesService.getScriptProperties().setProperty("ALERT_SETTINGS", JSON.stringify(clean));
      if (emailReportsState_().on) installAlertTriggers_(clean);   // summary hour may have changed
      auditLog_(USER_LOG_SHEET_NAME, "EMAIL REPORTS", "SETTINGS SAVED", "", rows.length + " recipient(s)", s);
      return Object.assign(emailReportsState_(), { message: "Email report settings saved." });
    });
  } catch (err) {
    console.error("saveEmailReportSettings", err);
    return { success: false, message: err.message };
  }
}

function installAlertTriggers_(st) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (ALERT_HANDLERS.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("runHourlyChecks").timeBased().everyHours(1).create();
  ScriptApp.newTrigger("runMorningSummary").timeBased().everyDays(1).atHour(st.summaryHour).create();
}

/** Admin: turn the scheduled emails (and the TALA Gmail import) on or off. */
function setEmailReportsOn(token, on) {
  const s = requireSession_(token);
  try {
    if (on) installAlertTriggers_(alertSettings_());
    else ScriptApp.getProjectTriggers().forEach(function (t) { if (ALERT_HANDLERS.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t); });
    auditLog_(USER_LOG_SHEET_NAME, "EMAIL REPORTS", on ? "TURNED ON" : "TURNED OFF", "", "", s);
    return Object.assign(emailReportsState_(), { message: on ? "Scheduled emails are ON." : "Scheduled emails are OFF." });
  } catch (err) {
    console.error("setEmailReportsOn", err);
    return { success: false, message: "Could not change the schedule: " + err.message + (/permission|authoriz/i.test(err.message) ? " — open the Apps Script editor and run setupEmailReports once to allow it." : "") };
  }
}

/** Admin: send one report now to yourself, to check what it looks like (alerts are sent even if nothing new). */
function sendTestReport(token, key) {
  const s = requireSession_(token);
  try {
    const t = REPORT_TYPES.filter(function (x) { return x.key === key; })[0];
    if (!t) return { success: false, message: "Unknown report." };
    const mail = key === "summary" ? morningSummaryMail_() : key === "talaimport"
      ? { subject: "TALA import — test", html: brandMail_("TALA IMPORT", "<p>This is a test. When a TALA report arrives by email it is imported automatically and the result is sent here.</p>") }
      : alertMail_(key, computeAlerts_(alertSettings_())[key] || [], true);
    MailApp.sendEmail({ to: s.email, subject: "[TEST] " + mail.subject, htmlBody: mail.html, body: htmlToText_(mail.html) });
    return { success: true, message: "Test \"" + t.label + "\" sent to " + s.email + "." };
  } catch (err) {
    console.error("sendTestReport", err);
    return { success: false, message: "Could not send: " + err.message };
  }
}

/** Run once from the Apps Script editor so Google asks for the email / trigger / Gmail permissions. */
function setupEmailReports() {
  const st = alertSettings_();
  try { GmailApp.getUserLabelByName(TALA_IMPORT_LABEL); } catch (e) { /* asks for Gmail permission */ }
  MailApp.getRemainingDailyQuota();
  installAlertTriggers_(st);
  return "Email reports are ON (hourly checks + morning summary at " + st.summaryHour + ":00).";
}

function isOurTrigger_(e) {
  if (!e || !e.triggerUid) return false;
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getUniqueId() === e.triggerUid; });
}

/** Trigger: every hour. Alerts (new items only) and the TALA Gmail import. */
function runHourlyChecks(e) {
  if (!isOurTrigger_(e)) return;
  const props = PropertiesService.getScriptProperties();
  props.setProperty("ALERT_LAST_HOURLY", String(Date.now()));
  try { sendAlerts_(); } catch (err) { console.error("sendAlerts_", err); }
  try { talaGmailImport_(); } catch (err) { console.error("talaGmailImport_", err); }
}

/** Trigger: once a day at the chosen hour. */
function runMorningSummary(e) {
  if (!isOurTrigger_(e)) return;
  PropertiesService.getScriptProperties().setProperty("ALERT_LAST_SUMMARY", String(Date.now()));
  monthlyArchive_();
  const to = recipientsFor_(getSpreadsheet_(), "summary");
  if (!to.length) return;
  const mail = morningSummaryMail_();
  MailApp.sendEmail({ to: to.join(","), subject: mail.subject, htmlBody: mail.html, body: htmlToText_(mail.html) });
}

// ---------- building the emails ----------

function brandMail_(title, inner) {
  return "<div style='font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;border:1px solid #D3D8DF;border-radius:12px;overflow:hidden;background:#fff'>" +
    "<div style='background:#15181E;border-bottom:4px solid #D92B26;padding:16px 22px;color:#fff'>" +
    "<div style='font-size:11px;letter-spacing:3px;color:#AEB6C2'>2C TRUCKING · OPERATIONS</div>" +
    "<div style='font-size:20px;font-weight:800;letter-spacing:1px;margin-top:3px'>" + htmlEsc_(title) + "</div></div>" +
    "<div style='padding:18px 22px;color:#1B1E24;font-size:14px;line-height:1.5'>" + inner + "</div>" +
    "<div style='padding:10px 22px;background:#EEF0F3;color:#6B7280;font-size:11px'>Sent automatically by the Operations Dashboard. Admin can change who gets this in Records &amp; Setup → Email Reports.</div></div>";
}
function mailTable_(head, rows) {
  if (!rows.length) return "<p style='color:#6B7280'>None.</p>";
  return "<table style='width:100%;border-collapse:collapse;font-size:13px'><tr>" + head.map(function (x) { return "<th style='text-align:left;background:#1F2329;color:#fff;padding:6px 8px'>" + htmlEsc_(x) + "</th>"; }).join("") + "</tr>" +
    rows.map(function (r, i) { return "<tr style='background:" + (i % 2 ? "#F6F7F9" : "#fff") + "'>" + r.map(function (c) { return "<td style='padding:6px 8px;border-bottom:1px solid #E3E6EA'>" + htmlEsc_(c) + "</td>"; }).join("") + "</tr>"; }).join("") + "</table>";
}
function htmlToText_(html) { return str_(html).replace(/<(br|\/p|\/tr|\/div)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim(); }
function fmtWhen_(ms) { return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), "MMM d, h:mm a"); }
function ago_(ms) { const h = (Date.now() - ms) / 3600e3; return h >= 48 ? (h / 24).toFixed(1) + " days" : Math.round(h) + " hours"; }

/** Open repairs (FOR REPAIR / PENDING PARTS / LINE-UP … not yet ROADWORTHY) from the MAINTENANCE LOG. */
function openRepairs_(ss) {
  const sh = ss.getSheetByName(MAINT_LOG_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getRange(2, 1, sh.getLastRow() - 1, MAINT_LOG_HEADERS.length).getValues();
  const open = {};
  data.map(function (r) { const d = parseSheetDate_(r[0]); return d ? { t: d.getTime(), plate: str_(r[1]).toUpperCase(), after: str_(r[3]).toUpperCase() } : null; })
    .filter(Boolean).sort(function (a, b) { return a.t - b.t; }).forEach(function (x) {
      const k = plateKey_(x.plate);
      if (/ROAD\s*WORTHY/.test(x.after)) delete open[k];
      else if (/REPAIR|PENDING\s*PARTS|LINE\s*-?\s*UP|UNDER\s*MAINT/.test(x.after)) { if (!open[k]) open[k] = { plate: x.plate, start: x.t, status: x.after }; else open[k].status = x.after; }
    });
  return Object.keys(open).map(function (k) { return open[k]; });
}

/** Everything that is over a limit right now: { longstay: [...], repair: [...], storage: [...], lct: [...] }, each item with a unique key. */
function computeAlerts_(st, data) {
  data = data || buildDashboardData_();
  const now = Date.now(), out = { longstay: [], repair: [], storage: [], lct: [], docs: [], fuel: [], pm: [] };
  try {
    readPmSchedule_(getSpreadsheet_(), data.fuel, st).forEach(function (t) {
      if (t.state !== "OVERDUE" && t.state !== "DUE SOON") return;
      out.pm.push({ key: "pm|" + t.id + "|" + t.lastIso + "|" + t.lastOdo + "|" + t.state, cells: [t.plate, t.task, t.state, t.dueText, t.lastText] });
    });
  } catch (e) { console.error("alerts: maintenance schedule", e); }
  try {
    readDocuments_(getSpreadsheet_()).forEach(function (d) {
      if (d.days === null || d.days > st.docDays) return;
      const stage = d.days < 0 ? "expired" : d.days <= 7 ? "week" : "soon";   // reminded again at 7 days and when expired
      out.docs.push({ key: "doc|" + d.id + "|" + d.expiryIso + "|" + stage, cells: [d.owner, d.doc, d.number || "-", d.expiryText, docDaysText_(d.days)] });
    });
  } catch (e) { console.error("alerts: documents", e); }
  try {
    fuelAnomalies_(data.fuel, st, now - 3 * 864e5, tankCapacities_(data.plates)).forEach(function (a) {
      out.fuel.push({ key: "fuel|" + a.plateKey + "|" + a.ts + "|" + a.type, cells: [a.plate, fmtWhen_(a.ts), a.liters === null ? "-" : a.liters + " L", a.odometer === null ? "-" : a.odometer, a.text] });
    });
  } catch (e) { console.error("alerts: fuel", e); }
  ((data.fleet || {}).active || []).forEach(function (it) {
    if (it.ts && now - it.ts > st.longStayDays * 864e5) out.longstay.push({ key: "stay|" + plateKey_(it.plate) + "|" + it.ts, cells: [it.plate, it.driver || it.assignedDriver || "-", ago_(it.ts), it.cargoStatus || "-", it.maintenanceStatus || "-"] });
  });
  openRepairs_(getSpreadsheet_()).forEach(function (r) {
    if (now - r.start > st.repairDays * 864e5) out.repair.push({ key: "repair|" + plateKey_(r.plate) + "|" + r.start, cells: [r.plate, r.status, ago_(r.start), fmtWhen_(r.start)] });
  });
  const tala = data.talaContainers || {}, S = tala.storage;
  if (S && S.limit && S.total >= S.limit * st.storagePct / 100) {
    out.storage.push({ key: "storage|" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd") + "|" + Math.floor(S.total / 5), cells: [S.total + " / " + S.limit, S.balance, S.c20, S.c40] });
  }
  (tala.rows || []).forEach(function (r) {
    if (r.lct && r.lct > now && r.lct - now <= st.lctHours * 3600e3) out.lct.push({ key: "lct|" + r.container + "|" + r.lct, cells: [r.container, r.size + "'", r.line || "-", r.destination || "-", fmtWhen_(r.lct)] });
  });
  return out;
}

const ALERT_TEXT = {
  longstay: { title: "TRUCKS INSIDE TOO LONG", intro: function (st) { return "These trucks have been inside the yard for more than " + st.longStayDays + " days."; }, head: ["Truck", "Driver", "Inside for", "Condition", "Maintenance"] },
  repair: { title: "REPAIRS TAKING TOO LONG", intro: function (st) { return "These trucks have been under repair / waiting for parts for more than " + st.repairDays + " days."; }, head: ["Truck", "Status", "For", "Since"] },
  storage: { title: "STORED BY 2C NEAR THE LIMIT", intro: function (st) { return "Containers stored by 2C reached " + st.storagePct + "% of the limit."; }, head: ["Stored / limit", "Balance", "20'", "40'"] },
  lct: { title: "TALA LCT EXPIRING SOON", intro: function (st) { return "These TALA containers' LCT expires within " + st.lctHours + " hours."; }, head: ["Container", "Size", "Shipping line", "Destination", "LCT"] },
  docs: { title: "DOCUMENTS EXPIRING", intro: function (st) { return "These licenses, registrations, insurance policies or permits expire within " + st.docDays + " days or have already expired. You are reminded again 7 days before and on expiry."; }, head: ["Driver / truck", "Document", "Number", "Expiry", "Status"] },
  pm: { title: "SCHEDULED MAINTENANCE DUE", intro: function (st) { return "These scheduled jobs are overdue or due soon (within " + st.pmWarnDays + " days or " + st.pmWarnKm + " km). You are reminded again when a job becomes overdue."; }, head: ["Truck", "Job", "Status", "Due", "Last done"] },
  fuel: { title: "UNUSUAL REFUELS", intro: function (st) { return "These refuels look unusual and should be checked against the fuel slips."; }, head: ["Truck", "When", "Liters", "Odometer", "Why"] }
};
function alertMail_(key, items, isTest) {
  const st = alertSettings_(), T = ALERT_TEXT[key];
  return { subject: T.title.charAt(0) + T.title.slice(1).toLowerCase() + " (" + items.length + ")",
           html: brandMail_(T.title, "<p>" + htmlEsc_(T.intro(st)) + (isTest && !items.length ? " <i>(nothing right now — this is how the email looks)</i>" : "") + "</p>" + mailTable_(T.head, items.map(function (x) { return x.cells; }))) };
}

/** Hourly: email each alert type to its recipients, only the items not sent before. */
function sendAlerts_() {
  const ss = getSpreadsheet_(), st = alertSettings_(), props = PropertiesService.getScriptProperties();
  let sent = {};
  try { sent = JSON.parse(props.getProperty("ALERT_SENT") || "{}"); } catch (e) { sent = {}; }
  const now = Date.now();
  Object.keys(sent).forEach(function (k) { if (now - sent[k] > 10 * 864e5) delete sent[k]; });   // forget after 10 days
  const all = computeAlerts_(st);
  Object.keys(ALERT_TEXT).forEach(function (key) {
    const fresh = (all[key] || []).filter(function (x) { return !sent[x.key]; });
    if (!fresh.length) return;
    const to = recipientsFor_(ss, key);
    if (to.length) {
      const mail = alertMail_(key, fresh);
      MailApp.sendEmail({ to: to.join(","), subject: mail.subject, htmlBody: mail.html, body: htmlToText_(mail.html) });
    }
    fresh.forEach(function (x) { sent[x.key] = now; });
  });
  props.setProperty("ALERT_SENT", JSON.stringify(sent));
}

function morningSummaryMail_() {
  const data = buildDashboardData_(), st = alertSettings_(), tz = Session.getScriptTimeZone(), now = Date.now();
  const active = (data.fleet || {}).active || [];
  const withDriver = active.filter(function (it) { return str_(it.driver || it.assignedDriver).replace("-", ""); }).length;
  const count = function (list, fn) { const c = {}; list.forEach(function (x) { const k = fn(x) || "NOT SET"; c[k] = (c[k] || 0) + 1; }); return Object.keys(c).sort().map(function (k) { return k + ": " + c[k]; }).join(" · "); };
  const y0 = new Date(); y0.setDate(y0.getDate() - 1); y0.setHours(0, 0, 0, 0);
  const y1 = new Date(y0.getTime()); y1.setHours(23, 59, 59, 999);
  const fuel = ((data.fuel || {}).rows || []).filter(function (r) { return r.ts >= y0.getTime() && r.ts <= y1.getTime(); });
  const liters = fuel.reduce(function (a, r) { return a + (r.liters || 0); }, 0);
  const tank = (data.fuel || {}).tank || {};
  const people = ((data.manpower || {}).latestStatus || []);
  const drivers = people.filter(function (p) { return p.isTrailerDriver; }).length;
  const repairs = openRepairs_(getSpreadsheet_());
  const S = (data.talaContainers || {}).storage;
  const talaRows = (data.talaContainers || {}).rows || [];
  const validLct = talaRows.filter(function (r) { return r.lct && r.lct > now; }).length;
  const expiring = talaRows.filter(function (r) { return r.lct && r.lct > now && r.lct - now <= 24 * 3600e3; });
  const long = active.filter(function (it) { return it.ts && now - it.ts > st.longStayDays * 864e5; }).sort(function (a, b) { return a.ts - b.ts; });
  const kv = function (k, v) { return "<tr><td style='padding:5px 8px;color:#6B7280;width:44%'>" + htmlEsc_(k) + "</td><td style='padding:5px 8px;font-weight:bold'>" + htmlEsc_(v) + "</td></tr>"; };
  const h = function (t) { return "<h3 style='font-size:13px;letter-spacing:2px;color:#15181E;border-bottom:2px solid #D92B26;padding-bottom:4px;margin:18px 0 6px'>" + htmlEsc_(t) + "</h3>"; };
  const inner =
    "<p style='margin-top:0'>Good morning! Here is the yard as of <b>" + Utilities.formatDate(new Date(), tz, "EEEE, MMMM d, h:mm a") + "</b>.</p>" +
    h("FLEET STATUS") + "<table style='width:100%;font-size:13px'>" +
      kv("Trucks inside", active.length + " (" + withDriver + " with driver, " + (active.length - withDriver) + " without)") +
      kv("Condition", count(active, function (x) { return str_(x.cargoStatus).toUpperCase(); })) +
      kv("Maintenance", count(active, function (x) { return str_(x.maintenanceStatus).toUpperCase(); })) +
      kv("Trailer drivers inside", drivers) + kv("Other staff inside", people.length - drivers) + "</table>" +
    h("INSIDE MORE THAN " + st.longStayDays + " DAYS") + mailTable_(["Truck", "Driver", "Inside for"], long.slice(0, 15).map(function (it) { return [it.plate, it.driver || it.assignedDriver || "-", ago_(it.ts)]; })) +
    h("UNDER REPAIR") + mailTable_(["Truck", "Status", "For"], repairs.map(function (r) { return [r.plate, r.status, ago_(r.start)]; })) +
    h("FUEL — YESTERDAY") + "<table style='width:100%;font-size:13px'>" + kv("Refuels", fuel.length) + kv("Liters", liters.toFixed(1)) +
      (tank.enabled ? kv("Tank balance", Number(tank.balance || 0).toFixed(1) + " L") : "") + "</table>" +
    (function () {
      let x = "";
      try {
        const docs = readDocuments_(getSpreadsheet_()).filter(function (d) { return d.days !== null && d.days <= st.docDays; });
        x += h("DOCUMENTS EXPIRING (" + st.docDays + " DAYS)") + mailTable_(["Driver / truck", "Document", "Expiry", "Status"], docs.slice(0, 25).map(function (d) { return [d.owner, d.doc, d.expiryText, docDaysText_(d.days)]; }));
      } catch (e) { console.error("summary: documents", e); }
      try {
        const due = readPmSchedule_(getSpreadsheet_(), data.fuel, st).filter(function (t) { return t.state === "OVERDUE" || t.state === "DUE SOON"; });
        x += h("SCHEDULED MAINTENANCE DUE") + mailTable_(["Truck", "Job", "Status", "Due"], due.slice(0, 25).map(function (t) { return [t.plate, t.task, t.state, t.dueText]; }));
      } catch (e) { console.error("summary: maintenance schedule", e); }
      try {
        const odd = fuelAnomalies_(data.fuel, st, y0.getTime(), tankCapacities_(data.plates)).filter(function (a) { return a.ts <= y1.getTime(); });
        x += h("UNUSUAL REFUELS — YESTERDAY") + mailTable_(["Truck", "When", "Liters", "Why"], odd.map(function (a) { return [a.plate, fmtWhen_(a.ts), a.liters === null ? "-" : a.liters + " L", a.text]; }));
      } catch (e) { console.error("summary: fuel", e); }
      return x;
    })() +
    h("TALA") + "<table style='width:100%;font-size:13px'>" +
      (S ? kv("Stored by 2C", S.total + " / " + S.limit + " (balance " + S.balance + ")") : "") +
      kv("Available containers with valid LCT", validLct) + kv("LCT expiring in 24 hours", expiring.length) + "</table>";
  return { subject: "Morning summary — " + Utilities.formatDate(new Date(), tz, "MMM d, yyyy"), html: brandMail_("MORNING SUMMARY", inner) };
}

// ---------- TALA reports from Gmail ----------

/** Hourly: TALA emails from the configured sender(s) with an Excel / CSV attachment are imported, then labelled. */
function talaGmailImport_() {
  const st = alertSettings_();
  if (!st.talaSender) return [];
  const senders = st.talaSender.split(/[\s,;]+/).filter(Boolean);
  const q = "(" + senders.map(function (x) { return "from:" + x; }).join(" OR ") + ") has:attachment newer_than:14d -label:\"" + TALA_IMPORT_LABEL + "\"" +
            (st.talaSubject ? " subject:(" + st.talaSubject + ")" : "");
  const threads = GmailApp.search(q, 0, 10);
  if (!threads.length) return [];
  const label = GmailApp.getUserLabelByName(TALA_IMPORT_LABEL) || GmailApp.createLabel(TALA_IMPORT_LABEL);
  const results = [];
  threads.forEach(function (th) {
    th.getMessages().forEach(function (m) {
      m.getAttachments().forEach(function (att) {
        const name = str_(att.getName());
        if (!/\.(xlsx|csv)$/i.test(name)) { if (/\.xls$/i.test(name)) results.push({ file: name, ok: false, message: "Old .xls format — ask TALA to send .xlsx or .csv." }); return; }
        try {
          const grid = attachmentGrid_(att);
          const r = talaImportGrid_(grid, name, "AUTO IMPORT (Gmail: " + str_(m.getFrom()).slice(0, 60) + ")");
          results.push({ file: name, ok: r.success, message: r.message });
        } catch (err) { results.push({ file: name, ok: false, message: err.message }); }
      });
    });
    th.addLabel(label);
  });
  PropertiesService.getScriptProperties().setProperty("TALA_LAST_IMPORT", fmtWhen_(Date.now()) + " — " + results.map(function (r) { return r.file + ": " + r.message; }).join(" | ").slice(0, 400));
  const to = recipientsFor_(getSpreadsheet_(), "talaimport");
  if (to.length && results.length) {
    const html = brandMail_("TALA REPORTS IMPORTED", "<p>These TALA files arrived by email and were loaded into the dashboard:</p>" +
      mailTable_(["File", "Result"], results.map(function (r) { return [r.file, (r.ok ? "OK — " : "NOT LOADED — ") + r.message]; })));
    MailApp.sendEmail({ to: to.join(","), subject: "TALA reports imported (" + results.length + ")", htmlBody: html, body: htmlToText_(html) });
  }
  return results;
}

/** Excel (.xlsx) or CSV attachment → array of rows (first worksheet; Excel dates stay as day numbers). */
function attachmentGrid_(blob) {
  const name = str_(blob.getName());
  if (/\.csv$/i.test(name)) return Utilities.parseCsv(blob.getDataAsString());
  const files = Utilities.unzip(blob.copyBlob().setContentType("application/zip"));
  const get = function (re) { return files.filter(function (f) { return re.test(f.getName()); }); };
  const shared = get(/^xl\/sharedStrings\.xml$/i)[0];
  const sheets = get(/^xl\/worksheets\/sheet\d+\.xml$/i).sort(function (a, b) { return Number(a.getName().replace(/\D/g, "")) - Number(b.getName().replace(/\D/g, "")); });
  if (!sheets.length) throw new Error("No worksheet found in " + name);
  return xlsxSheetGrid_(sheets[0].getDataAsString(), shared ? shared.getDataAsString() : "");
}

function xmlText_(s) {
  return str_(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); }).replace(/&#x([0-9a-f]+);/gi, function (_, n) { return String.fromCharCode(parseInt(n, 16)); }).replace(/&amp;/g, "&");
}
/** Worksheet XML + sharedStrings XML → rows (plain string parsing, so no extra Google service is needed). */
function xlsxSheetGrid_(sheetXml, sharedXml) {
  const strings = [];
  (str_(sharedXml).match(/<si>[\s\S]*?<\/si>/g) || []).forEach(function (si) {
    strings.push((si.match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>/g) || []).map(function (t) { return xmlText_(t.replace(/^<t(?:\s[^>]*)?>|<\/t>$/g, "")); }).join(""));
  });
  const colIndex = function (ref) { const L = ref.replace(/\d+/g, ""); let n = 0; for (let i = 0; i < L.length; i++) n = n * 26 + (L.charCodeAt(i) - 64); return n - 1; };
  const grid = [];
  const cellRe = /<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = cellRe.exec(str_(sheetXml)))) {
    const attrs = m[1], inner = m[2] || "";
    const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
    if (!ref) continue;
    const row = Number(ref.replace(/[A-Z]+/g, "")) - 1, col = colIndex(ref);
    const type = (/\bt="(\w+)"/.exec(attrs) || [])[1] || "n";
    const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
    let val = "";
    if (type === "s") val = strings[Number(v)] || "";
    else if (type === "inlineStr") val = xmlText_(((/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(inner)) || [])[1] || "");
    else if (type === "str" || type === "e") val = xmlText_(v || "");
    else if (type === "b") val = v === "1" ? "TRUE" : "FALSE";
    else val = v === undefined ? "" : Number(v);
    while (grid.length <= row) grid.push([]);
    const r = grid[row];
    while (r.length < col) r.push("");
    r[col] = val;
  }
  return grid;
}

/** Excel day number (1900 system) → Date in the script time zone. */
function serialToDate_(n) {
  const u = new Date(Math.round((Number(n) - 25569) * 86400000));
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds());
}
/** Cell → { d: [y, m, d] | null, t: [h, mi, s] | null } (Excel number, Date or text like the page's reader). */
function talaParts_(v) {
  if (v instanceof Date) return { d: v.getFullYear() > 1900 ? [v.getFullYear(), v.getMonth() + 1, v.getDate()] : null, t: [v.getHours(), v.getMinutes(), v.getSeconds()] };
  if (typeof v === "number" && isFinite(v)) {
    const d = serialToDate_(v);
    return { d: v >= 1 ? [d.getFullYear(), d.getMonth() + 1, d.getDate()] : null, t: v % 1 ? [d.getHours(), d.getMinutes(), d.getSeconds()] : null };
  }
  const t = str_(v).trim().toUpperCase(), out = {};
  if (!t) return out;
  const MON = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
  let m;
  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t))) out.d = [+m[1], +m[2], +m[3]];
  else if ((m = /(\d{1,2})[-\s]([A-Z]{3})[A-Z]*[-\s,]+(\d{2,4})/.exec(t)) && MON[m[2]]) out.d = [+m[3] < 100 ? +m[3] + 2000 : +m[3], MON[m[2]], +m[1]];
  else if ((m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(t))) { let mo = +m[1], d = +m[2]; if (mo > 12 && d <= 12) { const x = mo; mo = d; d = x; } out.d = [+m[3] < 100 ? +m[3] + 2000 : +m[3], mo, d]; }
  if (out.d && out.d[0] < 1950) out.d = null;
  if ((m = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/.exec(t))) { let h = +m[1]; if (m[4]) h = h % 12 + (m[4] === "PM" ? 12 : 0); out.t = [h, +m[2], +(m[3] || 0)]; }
  return out;
}
function talaCellMs_(dateV, timeV) {
  const a = talaParts_(dateV), b = talaParts_(timeV === undefined ? "" : timeV);
  const d = a.d || b.d; if (!d) return null;
  const t = b.t || a.t || [0, 0, 0];
  const dt = new Date(d[0], d[1] - 1, d[2], t[0], t[1], t[2]);
  return isNaN(dt.getTime()) ? null : dt.getTime();
}

/** A TALA report grid → saved as an Available Report or a Movements Report (same rules as the page upload). */
function talaImportGrid_(grid, fileName, by) {
  const norm = function (v) { return str_(v).trim().toUpperCase(); };
  const hi = grid.findIndex(function (r) { return (r || []).some(function (c) { return /CONTAINER\s*NO/.test(norm(c)); }); });
  if (hi < 0) return { success: false, message: "No CONTAINER NO. column — not a TALA report." };
  const head = grid[hi].map(function (c) { return norm(c).replace(/[^A-Z0-9]/g, ""); });
  const top = grid.slice(0, hi).map(function (r) { return (r || []).map(str_).join(" "); }).join(" ");
  const isMoves = head.indexOf("DATEIN") !== -1 || head.indexOf("DATEOUT") !== -1;
  const col = function () { for (let i = 0; i < arguments.length; i++) { const k = head.indexOf(arguments[i]); if (k >= 0) return k; } return -1; };
  const isContainer = function (v) { return /^[A-Z]{3,4}U?\d{5,8}/.test(norm(v).replace(/\s+/g, "")); };
  if (isMoves) {
    const c = { principal: col("PRINCIPAL"), dIn: col("DATEIN"), tIn: col("TIMEIN"), dOut: col("DATEOUT"), tOut: col("TIMEOUT"), container: col("CONTAINERNO"),
                size: col("SIZE"), condition: col("CONDITION"), consignee: col("CONSIGNEE"), line: col("SHIPPINGLINES", "SHIPPINGLINE"),
                trucking: col("TRUCKING"), driver: col("DRIVER"), plate: col("PLATENO", "PLATENUMBER", "PLATE") };
    const g = function (r, k) { return c[k] >= 0 ? r[c[k]] : ""; };
    const rows = [];
    for (let i = hi + 1; i < grid.length; i++) {
      const r = grid[i] || [], cno = norm(g(r, "container")).replace(/\s+/g, "");
      if (!cno) { if (rows.length && !r.some(function (x) { return norm(x); })) break; continue; }
      if (!isContainer(cno)) continue;
      const base = { container: cno, size: str_(g(r, "size")), line: str_(g(r, "line")), condition: str_(g(r, "condition")), consignee: str_(g(r, "consignee")),
                     driver: str_(g(r, "driver")), plate: str_(g(r, "plate")), principal: str_(g(r, "principal")), trucking: str_(g(r, "trucking")) };
      const tin = talaCellMs_(g(r, "dIn"), g(r, "tIn")), tout = talaCellMs_(g(r, "dOut"), g(r, "tOut"));
      if (tin) rows.push(Object.assign({ move: "IN", ts: tin }, base));
      if (tout) rows.push(Object.assign({ move: "OUT", ts: tout }, base));
    }
    const per = /FROM\s+(\S+)\s+TO\s+(\S+)/i.exec(top);
    return talaMovesSave_({ fileName: fileName, period: per ? per[1] + " TO " + per[2] : "", rows: rows }, by);
  }
  // Available Report: the 17 columns in TALA_CONTAINER_HEADERS order
  const want = TALA_CONTAINER_HEADERS.map(function (w) { return w.replace(/[^A-Z0-9]/g, ""); });
  const idx = want.map(function (w) { return head.indexOf(w); });
  const dateCols = { 9: true, 11: true, 12: true, 14: true };   // LCT, BOOKING DATE, BOOKING TIME, DATE OUT AND TIMESTAMP
  const tz = Session.getScriptTimeZone(), rows = [], lct = [];
  for (let i = hi + 1; i < grid.length; i++) {
    const r = grid[i] || [], cno = idx[2] >= 0 ? norm(r[idx[2]]) : "";
    if (!cno) { if (rows.length && !r.some(function (x) { return norm(x); })) break; continue; }
    if (!isContainer(cno)) continue;
    rows.push(idx.map(function (j, k) {
      const v = j >= 0 ? r[j] : "";
      if (dateCols[k] && typeof v === "number") return Utilities.formatDate(serialToDate_(v), tz, v % 1 && v >= 1 ? "MM/dd/yyyy HH:mm" : v >= 1 ? "MM/dd/yyyy" : "HH:mm");
      return str_(v);
    }));
    lct.push(idx[9] >= 0 ? talaCellMs_(r[idx[9]]) : null);
  }
  const asOf = /AS\s*OF\s*([0-9\/\-]+)/i.exec(top);
  return talaReportSave_({ fileName: fileName, reportDate: asOf ? asOf[1] : "", rows: rows, lct: lct }, by);
}


// ==========================================
// 12. INBOUND API (outside software sends container records)
// ==========================================
// POST <web app /exec URL> with a JSON body:
//   { "api_key": "2c_...", "type": "container_movements" | "container_inventory" | "ping", "records": [ ... ] }
// Keys are made / revoked by an Admin in Records & Setup → API Access (only a SHA-256 of each key is kept).
// Every call is written to the API LOG sheet. The reply is always JSON: { ok: true|false, ... }.

const API_KEYS_PROP = "API_KEYS";
const API_LOG_SHEET_NAME = "API LOG";
const API_LOG_HEADERS = ["TIMESTAMP", "KEY NAME", "TYPE", "RECORDS", "RESULT", "MESSAGE"];
const API_MAX_RECORDS = 5000;
const API_MAX_CALLS_PER_MINUTE = 30;
const API_TYPES = ["ping", "container_movements", "container_inventory"];

function doPost(e) {
  let out;
  try { out = handleApi_(e); }
  catch (err) { console.error("doPost", err); out = { ok: false, error: "Server error: " + err.message }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function sha256Hex_(s) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str_(s), Utilities.Charset.UTF_8)); }
function apiKeys_() {
  try { const v = JSON.parse(PropertiesService.getScriptProperties().getProperty(API_KEYS_PROP) || "[]"); return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}
function saveApiKeys_(keys) { PropertiesService.getScriptProperties().setProperty(API_KEYS_PROP, JSON.stringify(keys)); }

function apiLog_(keyName, type, count, ok, message) {
  try {
    logSheet_(getSpreadsheet_(), API_LOG_SHEET_NAME, API_LOG_HEADERS)
      .appendRow([new Date(), str_(keyName), str_(type).slice(0, 40), count, ok ? "OK" : "REJECTED", str_(message).slice(0, 300)]);
  } catch (err) { console.error("apiLog_", err); }
}

/** First value found under any of these names (outside systems spell fields differently). */
function apiField_(r, names) {
  for (let i = 0; i < names.length; i++) {
    const v = r[names[i]];
    if (v !== undefined && v !== null && str_(v) !== "") return v;
  }
  return "";
}

/** Date-time sent by the outside system -> ms, or null.
 *  Accepts epoch ms / seconds, ISO 8601 with an offset ("2026-11-03T14:30:00+08:00" or "...Z"),
 *  or a local Manila time without an offset ("2026-11-03 14:30", "11/03/2026 14:30" = month first). */
function apiTimeMs_(v) {
  if (v === "" || v === null || v === undefined) return null;
  if (typeof v === "number" || /^\d{9,13}$/.test(str_(v))) {
    const n = Number(v);
    return n < 1e11 ? n * 1000 : n;
  }
  const s = str_(v).trim();
  if (/(Z|[+\-]\d{2}:?\d{2})$/i.test(s) && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const ms = Date.parse(s);
    return isNaN(ms) ? null : ms;
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s), y, mo, d, h, mi, se;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); se = +(m[6] || 0); }
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(s);
    if (!m) return null;
    mo = +m[1]; d = +m[2]; y = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); se = +(m[6] || 0);
    if (m[7]) { const pm = /pm/i.test(m[7]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  // the script's time zone (Asia/Manila) as a fixed offset
  const z = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "Asia/Manila", "Z");
  const zm = /^([+\-])(\d{2})(\d{2})$/.exec(z), off = zm ? (zm[1] === "-" ? -1 : 1) * (Number(zm[2]) * 60 + Number(zm[3])) : 480;
  return Date.UTC(y, mo - 1, d, h, mi, se) - off * 60000;
}

function handleApi_(e) {
  const raw = (e && e.postData && e.postData.contents) || "";
  if (!raw) return { ok: false, error: "Send a JSON body. See the API Access page for an example." };
  if (raw.length > 8 * 1024 * 1024) return { ok: false, error: "The request is too large (max 8 MB)." };
  let body;
  try { body = JSON.parse(raw); } catch (err) { return { ok: false, error: "The body is not valid JSON." }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "The body must be a JSON object." };

  const given = str_(body.api_key || body.apiKey || (e.parameter && e.parameter.api_key)).trim();
  const hash = given ? sha256Hex_(given) : "";
  const key = hash ? apiKeys_().filter(function (k) { return k.active && k.hash === hash; })[0] : null;
  const type = str_(body.type).trim().toLowerCase();
  if (!key) { apiLog_("(invalid key)", type, 0, false, "Invalid or revoked API key"); return { ok: false, error: "Invalid or revoked API key." }; }

  // a simple per-key limit, so a looping sender cannot flood the sheet
  const cache = CacheService.getScriptCache(), slot = "apirate_" + key.id + "_" + Math.floor(Date.now() / 60000);
  const used = Number(cache.get(slot) || 0) + 1;
  cache.put(slot, String(used), 120);
  if (used > API_MAX_CALLS_PER_MINUTE) {
    apiLog_(key.name, type, 0, false, "Too many calls");
    return { ok: false, error: "Too many calls. The limit is " + API_MAX_CALLS_PER_MINUTE + " per minute; send records in batches." };
  }

  const records = Array.isArray(body.records) ? body.records : [];
  let res;
  if (type === "ping") res = { ok: true, message: "Connected to 2C Trucking.", key_name: key.name, server_time: new Date().toISOString() };
  else if (API_TYPES.indexOf(type) === -1) res = { ok: false, error: "Unknown type \"" + type + "\". Use one of: " + API_TYPES.join(", ") + "." };
  else if (!records.length) res = { ok: false, error: "\"records\" must be a non-empty array." };
  else if (records.length > API_MAX_RECORDS) res = { ok: false, error: "Too many records in one call (max " + API_MAX_RECORDS + ")." };
  else if (type === "container_movements") res = apiContainerMovements_(records, key, body);
  else res = apiContainerInventory_(records, key, body);

  apiLog_(key.name, type, records.length, res.ok, res.ok ? (res.message || "") : res.error);
  try {
    withLock_(function () {
      const keys = apiKeys_(), k = keys.filter(function (x) { return x.id === key.id; })[0];
      if (k) { k.lastUsed = Date.now(); k.calls = (Number(k.calls) || 0) + 1; saveApiKeys_(keys); }
    });
  } catch (err) { console.error("api key usage", err); }
  return res;
}

/** Container IN / OUT movements → TALA 2C MOVEMENTS ledger (drives the "stored by 2C" counter). */
function apiContainerMovements_(records, key, body) {
  const rows = [], errors = [];
  records.forEach(function (r, i) {
    if (!r || typeof r !== "object") { errors.push({ index: i, error: "not an object" }); return; }
    const container = str_(apiField_(r, ["container_no", "container", "containerNo", "container_number"])).toUpperCase().replace(/\s+/g, "");
    let move = str_(apiField_(r, ["move", "movement", "direction"])).toUpperCase();
    if (/^(IN|GATE[\s_-]?IN|ENTRY|STORED?)$/.test(move)) move = "IN";
    else if (/^(OUT|GATE[\s_-]?OUT|EXIT|PULL[\s_-]?OUT|RELEASED?)$/.test(move)) move = "OUT";
    const ts = apiTimeMs_(apiField_(r, ["datetime", "date_time", "timestamp", "time", "date"]));
    const why = [];
    if (!container) why.push("container_no is missing");
    if (move !== "IN" && move !== "OUT") why.push("move must be IN or OUT");
    if (!ts) why.push("datetime is missing or not a date");
    else if (ts > Date.now() + 36e5) why.push("datetime is in the future");
    if (why.length) { errors.push({ index: i, container_no: container, error: why.join("; ") }); return; }
    rows.push({
      move: move, ts: ts, container: container,
      size: apiField_(r, ["size", "container_size"]), line: apiField_(r, ["shipping_line", "line"]),
      condition: apiField_(r, ["condition"]), consignee: apiField_(r, ["consignee"]),
      driver: apiField_(r, ["driver", "driver_name"]), plate: apiField_(r, ["plate_no", "plate", "truck_plate"]),
      principal: apiField_(r, ["principal"]), trucking: apiField_(r, ["trucking", "trucking_company", "hauler"])
    });
  });
  if (!rows.length) return { ok: false, error: "No valid records.", rejected: errors.length, errors: errors.slice(0, 50) };
  const saved = talaMovesSave_({ rows: rows, fileName: "API · " + key.name, period: str_(body.reference).slice(0, 60) }, "API: " + key.name);
  if (!saved.success) return { ok: false, error: saved.message, errors: errors.slice(0, 50) };
  return { ok: true, message: saved.message, received: records.length, added: saved.added, already_received: saved.skipped,
           not_2c: saved.other, rejected: errors.length, errors: errors.slice(0, 50) };
}

/** The complete current container list → replaces the TALA CONTAINERS sheet (same as uploading an Available Report). */
function apiContainerInventory_(records, key, body) {
  const F = [["principal"], ["shipping_line", "line"], ["container_no", "container", "containerNo"], ["size"], ["days_stored"],
             ["condition"], ["classification"], ["location"], ["destination"], ["lct"], ["driver"], ["booking_date"],
             ["booking_time"], ["queue"], ["date_out", "date_out_and_timestamp"], ["status"], ["comments", "remarks"]];
  const rows = [], lct = [], errors = [];
  records.forEach(function (r, i) {
    if (!r || typeof r !== "object") { errors.push({ index: i, error: "not an object" }); return; }
    const v = F.map(function (names) { return str_(apiField_(r, names)); });
    v[2] = v[2].toUpperCase().replace(/\s+/g, "");
    if (!v[2]) { errors.push({ index: i, error: "container_no is missing" }); return; }
    const l = v[9] ? apiTimeMs_(v[9]) : null;
    if (v[9] && !l) { errors.push({ index: i, container_no: v[2], error: "lct is not a date" }); return; }
    rows.push(v); lct.push(l);
  });
  if (!rows.length) return { ok: false, error: "No valid records.", rejected: errors.length, errors: errors.slice(0, 50) };
  const saved = talaReportSave_({ rows: rows, lct: lct, fileName: "API · " + key.name, reportDate: str_(body.report_date).slice(0, 40) }, "API: " + key.name);
  if (!saved.success) return { ok: false, error: saved.message, errors: errors.slice(0, 50) };
  return { ok: true, message: saved.message, received: records.length, saved: saved.count, rejected: errors.length, errors: errors.slice(0, 50) };
}

// ---------- Admin: API Access page ----------
function apiKeyView_(k) {
  return { id: k.id, name: k.name, prefix: k.prefix, created: k.created, createdBy: k.createdBy, active: !!k.active,
           lastUsed: Number(k.lastUsed) || 0, calls: Number(k.calls) || 0, revokedAt: Number(k.revokedAt) || 0 };
}
function apiState_() {
  let url = "";
  try { url = ScriptApp.getService().getUrl() || ""; } catch (e) { url = ""; }
  let log = [];
  const sh = getSpreadsheet_().getSheetByName(API_LOG_SHEET_NAME);
  if (sh && sh.getLastRow() > 1) {
    const n = Math.min(30, sh.getLastRow() - 1);
    log = sh.getRange(sh.getLastRow() - n + 1, 1, n, API_LOG_HEADERS.length).getValues().reverse().map(function (r) {
      return { ts: r[0] instanceof Date ? r[0].getTime() : 0, key: str_(r[1]), type: str_(r[2]), records: Number(r[3]) || 0, ok: str_(r[4]) === "OK", message: str_(r[5]) };
    });
  }
  return { success: true, url: url, keys: apiKeys_().map(apiKeyView_), log: log, types: API_TYPES,
           limits: { records: API_MAX_RECORDS, perMinute: API_MAX_CALLS_PER_MINUTE } };
}
function getApiSettings(token) {
  requireSession_(token);
  try { return apiState_(); } catch (err) { console.error("getApiSettings", err); return { success: false, message: err.message }; }
}
/** Makes a key for one outside system. The full key is returned ONCE; only its SHA-256 is stored. */
function createApiKey(token, name) {
  const s = requireSession_(token);
  try {
    name = str_(name).trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) return { success: false, message: "Type the name of the system that will use the key." };
    const secret = "2c_" + Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").slice(0, 16);
    const made = withLock_(function () {
      const keys = apiKeys_();
      if (keys.some(function (k) { return k.active && k.name.toLowerCase() === name.toLowerCase(); }))
        return { success: false, message: "An active key named \"" + name + "\" already exists. Revoke it first or use another name." };
      if (keys.length >= 50) return { success: false, message: "Too many keys. Revoke and remove old ones first." };
      keys.push({ id: Utilities.getUuid().slice(0, 8), name: name, hash: sha256Hex_(secret), prefix: secret.slice(0, 9),
                  created: Date.now(), createdBy: whoOf_(s), active: true, lastUsed: 0, calls: 0 });
      saveApiKeys_(keys);
      return null;
    });
    if (made) return made;
    auditLog_(USER_LOG_SHEET_NAME, "API KEY: " + name, "API KEY CREATED", "", secret.slice(0, 9) + "…", s);
    return Object.assign(apiState_(), { key: secret, message: "Key created for " + name + ". Copy it now: it is shown only once." });
  } catch (err) { console.error("createApiKey", err); return { success: false, message: err.message }; }
}
function revokeApiKey(token, id) {
  const s = requireSession_(token);
  try {
    let name = "";
    withLock_(function () {
      const keys = apiKeys_(), k = keys.filter(function (x) { return x.id === str_(id); })[0];
      if (k && k.active) { k.active = false; k.revokedAt = Date.now(); name = k.name; saveApiKeys_(keys); }
    });
    if (!name) return { success: false, message: "That key was not found or is already revoked." };
    auditLog_(USER_LOG_SHEET_NAME, "API KEY: " + name, "API KEY REVOKED", "active", "revoked", s);
    return Object.assign(apiState_(), { message: "Key for " + name + " revoked. That system can no longer send data." });
  } catch (err) { console.error("revokeApiKey", err); return { success: false, message: err.message }; }
}

// ==========================================
// 13. FUEL ANOMALIES · DOCUMENT EXPIRY · ATTENDANCE & TRIP SUMMARY   (v1.1.0)
// ==========================================

// ---------- Unusual refuels ----------
/**
 * Refuels on or after sinceMs that look wrong, newest first:
 *   TOO_MANY_LITERS  more liters than a tank holds (st.fuelMaxLiters)
 *   TOO_SOON         the same truck refuelled again within st.fuelMinHours
 *   ODO_JUMP         the odometer moved more than st.fuelMaxKm since the truck's last refuel
 *   ODO_BACK         the odometer went down or did not move
 * [{ type, text, plate, plateKey, ts, liters, odometer, rowIndex }]
 */
function tankCapacities_(plates) {
  const caps = {};
  ((plates || {}).list || plates || []).forEach(function (t) { const n = toNumber_(t.tankCapacity); if (n > 0) caps[plateKey_(t.plate)] = n; });
  return caps;
}
function fuelAnomalies_(fuel, st, sinceMs, caps) {
  caps = caps || {};
  const rows = ((fuel || {}).rows || []).filter(function (r) { return r.ts && r.plateKey; });
  const byPlate = {};
  rows.forEach(function (r) { (byPlate[r.plateKey] || (byPlate[r.plateKey] = [])).push(r); });
  const out = [];
  const add = function (r, type, text) {
    out.push({ type: type, text: text, plate: r.plate, plateKey: r.plateKey, ts: r.ts, liters: r.liters, odometer: r.odometer, rowIndex: r.rowIndex });
  };
  const n1 = function (v) { return Math.round(v * 10) / 10; };
  Object.keys(byPlate).forEach(function (k) {
    const list = byPlate[k].sort(function (a, b) { return a.ts - b.ts; });
    list.forEach(function (r, i) {
      if (r.ts < sinceMs) return;
      const cap = caps[k] || st.fuelMaxLiters;   // this truck's tank, else the general limit
      if (cap > 0 && r.liters !== null && r.liters > cap)
        add(r, "TOO_MANY_LITERS", n1(r.liters) + " L is more than " + (caps[k] ? "this truck's tank holds (" + cap + " L)" : "a tank holds (limit " + cap + " L)"));
      const prev = i > 0 ? list[i - 1] : null;
      if (prev && st.fuelMinHours > 0) {
        const hrs = (r.ts - prev.ts) / 3600e3;
        if (hrs < st.fuelMinHours) add(r, "TOO_SOON", "Refuelled again after only " + n1(hrs) + " h (" + (prev.liters === null ? "?" : n1(prev.liters)) + " L, then " + (r.liters === null ? "?" : n1(r.liters)) + " L)");
      }
      if (st.fuelMaxKm > 0 && r.distance !== null && r.distance !== undefined && r.distance > st.fuelMaxKm)
        add(r, "ODO_JUMP", "Odometer jumped " + Math.round(r.distance) + " km since the last refuel (limit " + st.fuelMaxKm + " km)");
      if (r.flag === "CHECK_ODOMETER")
        add(r, "ODO_BACK", "Odometer " + r.odometer + " is not higher than the last reading" + (r.prevOdometer !== null && r.prevOdometer !== undefined ? " (" + r.prevOdometer + ")" : ""));
    });
  });
  return out.sort(function (a, b) { return b.ts - a.ts; });
}

// ---------- Document expiry (driver's licenses, LTO registration, insurance, permits) ----------
const DOCUMENTS_SHEET_NAME = "DOCUMENTS";
const DOCUMENT_HEADERS = ["ID", "KIND", "OWNER", "DOCUMENT", "NUMBER", "EXPIRY DATE", "REMARKS", "UPDATED AT", "UPDATED BY", "FILE"];
const DOC_FILE_FOLDER_ID = "";            // optional Drive folder for uploaded scans (blank = same as PHOTO_FOLDER_ID / My Drive)
const DOC_FILE_MAX_BYTES = 8 * 1024 * 1024;
const DOC_FILE_TYPES = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/i;

/** The DOCUMENTS sheet, with the FILE column added to sheets made by version 1.1. */
function documentsSheet_(ss) {
  const sh = logSheet_(ss, DOCUMENTS_SHEET_NAME, DOCUMENT_HEADERS);
  if (sh.getMaxColumns() < DOCUMENT_HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), DOCUMENT_HEADERS.length - sh.getMaxColumns());
  const head = sh.getRange(1, 1, 1, DOCUMENT_HEADERS.length).getValues()[0];
  if (DOCUMENT_HEADERS.some(function (h, i) { return str_(head[i]).toUpperCase() !== h; })) sh.getRange(1, 1, 1, DOCUMENT_HEADERS.length).setValues([DOCUMENT_HEADERS]).setFontWeight("bold");
  return sh;
}

/** Saves an uploaded scan / photo (image or PDF) to Drive, viewable by anyone with the link. Returns its link. */
function saveDocFile_(base64, mime, name) {
  mime = str_(mime).toLowerCase();
  if (!DOC_FILE_TYPES.test(mime)) throw new Error("The file must be a photo (JPG, PNG) or a PDF.");
  const bytes = Utilities.base64Decode(str_(base64));
  if (!bytes.length) throw new Error("The file is empty.");
  if (bytes.length > DOC_FILE_MAX_BYTES) throw new Error("The file is too big (max 8 MB).");
  const blob = Utilities.newBlob(bytes, mime, str_(name).replace(/[\\\/:*?"<>|]+/g, " ").slice(0, 120) || "document");
  const folderId = DOC_FILE_FOLDER_ID || PHOTO_FOLDER_ID;
  const file = folderId ? DriveApp.getFolderById(folderId).createFile(blob) : DriveApp.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}
const DOC_KINDS = ["DRIVER", "TRUCK", "COMPANY"];
const DOC_TYPES = ["DRIVER'S LICENSE", "LTO REGISTRATION (OR/CR)", "INSURANCE", "LTFRB / FRANCHISE", "PERMIT", "MEDICAL / DRUG TEST", "OTHER"];
const DOC_ROLES = ["admin", "hr", "maintenance"];

function docDaysText_(days) {
  if (days === null) return "No expiry date";
  if (days < 0) return "EXPIRED " + (-days) + " day" + (days === -1 ? "" : "s") + " ago";
  if (days === 0) return "EXPIRES TODAY";
  return "in " + days + " day" + (days === 1 ? "" : "s");
}

/** Every row of the DOCUMENTS sheet, soonest expiry first. days = whole days until the expiry date (negative = expired). */
function readDocuments_(ss) {
  const sh = ss.getSheetByName(DOCUMENTS_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getRange(2, 1, sh.getLastRow() - 1, Math.min(DOCUMENT_HEADERS.length, sh.getMaxColumns())).getValues();
  const tz = Session.getScriptTimeZone();
  const today = parseIsoDate_(Utilities.formatDate(new Date(), tz, "yyyy-MM-dd")).getTime();
  const out = [];
  data.forEach(function (r, i) {
    if (!str_(r[0]) || !str_(r[2])) return;
    const d = parseSheetDate_(r[5]);
    const iso = d ? Utilities.formatDate(d, tz, "yyyy-MM-dd") : "";
    const day = iso ? parseIsoDate_(iso).getTime() : null;
    out.push({
      rowIndex: i + 2, id: str_(r[0]), kind: str_(r[1]).toUpperCase(), owner: str_(r[2]).toUpperCase(), doc: str_(r[3]).toUpperCase(), number: str_(r[4]),
      expiryIso: iso, expiryText: d ? Utilities.formatDate(d, tz, "MMM d, yyyy") : "-", days: day === null ? null : Math.round((day - today) / 864e5),
      remarks: str_(r[6]), updatedAt: r[7] instanceof Date ? r[7].getTime() : 0, updatedBy: str_(r[8]), file: str_(r[9])
    });
  });
  return out.sort(function (a, b) { return (a.days === null ? 1e9 : a.days) - (b.days === null ? 1e9 : b.days) || (a.owner < b.owner ? -1 : 1); });
}

function documentsState_(ss) {
  const st = alertSettings_();
  let drivers = [], trucks = [];
  try { drivers = readManpowerList_(ss).list.filter(function (m) { return str_(m.status).toLowerCase() !== "inactive"; }).map(function (m) { return str_(m.colA).toUpperCase(); }).filter(Boolean).sort(); } catch (e) { console.error("documents: drivers", e); }
  try { trucks = readPlates_(ss).list.map(function (t) { return t.plate; }); } catch (e) { console.error("documents: trucks", e); }
  const docs = readDocuments_(ss), missing = [];
  // every truck needs its registration and insurance; every driver needs a license
  try {
    const has = function (kind, owner, re) { return docs.some(function (d) { return d.kind === kind && (kind === "TRUCK" ? plateKey_(d.owner) === plateKey_(owner) : d.owner === owner) && re.test(d.doc); }); };
    trucks.forEach(function (p) {
      if (!has("TRUCK", p, /REGISTRATION|OR\s*\/\s*CR/)) missing.push({ kind: "TRUCK", owner: p, doc: "LTO REGISTRATION (OR/CR)" });
      if (!has("TRUCK", p, /INSURANCE/)) missing.push({ kind: "TRUCK", owner: p, doc: "INSURANCE" });
    });
    readManpowerList_(ss).list.forEach(function (m) {
      const name = str_(m.colA).toUpperCase().replace(/\s+/g, " ");
      if (!name || str_(m.status).toLowerCase() === "inactive" || !/DRIVER/i.test(str_(m.colB))) return;
      if (!has("DRIVER", name, /LICEN[SC]E/)) missing.push({ kind: "DRIVER", owner: name, doc: "DRIVER'S LICENSE", position: str_(m.colB).toUpperCase() });
    });
  } catch (e) { console.error("documents: missing", e); }
  return { success: true, docs: docs, missing: missing, warnDays: st.docDays, kinds: DOC_KINDS, types: DOC_TYPES, drivers: drivers, trucks: trucks };
}

/** Documents tab (Admin, HR, Maintenance). */
function getDocuments(token) {
  requireSession_(token, DOC_ROLES);
  try { return documentsState_(getSpreadsheet_()); }
  catch (err) { console.error("getDocuments", err); return { success: false, message: err.message }; }
}

/** Adds a document (no id) or updates one.
 *  payload = { id, kind, owner, doc, number, expiry: "yyyy-MM-dd", remarks, fileData (base64), fileMime, fileName, removeFile } */
function saveDocument(token, payload) {
  const s = requireSession_(token, DOC_ROLES);
  try {
    payload = payload || {};
    const kind = str_(payload.kind).toUpperCase();
    if (DOC_KINDS.indexOf(kind) === -1) return { success: false, message: "Choose Driver, Truck or Company." };
    const owner = str_(payload.owner).toUpperCase().replace(/\s+/g, " ").slice(0, 80);
    if (!owner) return { success: false, message: kind === "TRUCK" ? "Choose the truck." : kind === "DRIVER" ? "Choose the employee." : "Type the company or office." };
    const doc = str_(payload.doc).toUpperCase().replace(/\s+/g, " ").slice(0, 60);
    if (!doc) return { success: false, message: "Choose the kind of document." };
    const expiry = parseIsoDate_(payload.expiry);
    if (!expiry) return { success: false, message: "Pick the expiry date." };
    const number = str_(payload.number).toUpperCase().slice(0, 60), remarks = str_(payload.remarks).slice(0, 200);
    // checks that do not need the upload come first, so a refused save leaves no stray file in Drive
    const pre = readDocuments_(getSpreadsheet_()), preId = str_(payload.id);
    if (pre.some(function (d) { return d.id !== preId && d.owner === owner && d.doc === doc; })) return { success: false, message: owner + " already has " + doc + " on the list. Edit that one instead." };
    if (preId && !pre.some(function (d) { return d.id === preId; })) return { success: false, message: "That document was removed. Please refresh." };
    let newFile = "";
    if (payload.fileData) {
      const ext = /pdf/i.test(str_(payload.fileMime)) ? ".pdf" : /png/i.test(str_(payload.fileMime)) ? ".png" : ".jpg";
      newFile = saveDocFile_(payload.fileData, payload.fileMime, owner + " - " + doc + " (exp " + Utilities.formatDate(expiry, Session.getScriptTimeZone(), "yyyy-MM-dd") + ")" + ext);
    }
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = documentsSheet_(ss);
      const docs = readDocuments_(ss), id = str_(payload.id);
      const clash = docs.filter(function (d) { return d.id !== id && d.owner === owner && d.doc === doc; })[0];
      if (clash) return { success: false, message: owner + " already has " + doc + " on the list. Edit that one instead." };
      const old = id ? (docs.filter(function (d) { return d.id === id; })[0] || {}).file || "" : "";
      const file = newFile || (payload.removeFile ? "" : old);
      const row = [id, kind, owner, doc, number, expiry, remarks, new Date(), whoOf_(s), file];
      const tz = Session.getScriptTimeZone(), show = Utilities.formatDate(expiry, tz, "MMM d, yyyy");
      if (id) {
        const cur = docs.filter(function (d) { return d.id === id; })[0];
        if (!cur) return { success: false, message: "That document was removed. Please refresh." };
        sh.getRange(cur.rowIndex, 1, 1, DOCUMENT_HEADERS.length).setValues([row]);
        auditLog_(kind === "TRUCK" ? TRUCK_LOG_SHEET_NAME : MANPOWER_LOG_SHEET_NAME, owner, "DOCUMENT: " + doc, cur.expiryText + (cur.number ? " · " + cur.number : ""), show + (number ? " · " + number : "") + (newFile ? " · new file uploaded" : old && !file ? " · file removed" : ""), s);
        if (old && old !== file) { try { DriveApp.getFileById(driveFileId_(old)).setTrashed(true); } catch (e) { /* not ours / already gone */ } }
      } else {
        row[0] = Utilities.getUuid().slice(0, 8);
        sh.appendRow(row);
        auditLog_(kind === "TRUCK" ? TRUCK_LOG_SHEET_NAME : MANPOWER_LOG_SHEET_NAME, owner, "DOCUMENT ADDED: " + doc, "", show + (number ? " · " + number : "") + (newFile ? " · file uploaded" : ""), s);
      }
      sh.getRange(2, 6, Math.max(sh.getLastRow() - 1, 1), 1).setNumberFormat("mm/dd/yyyy");
      SpreadsheetApp.flush();
      return Object.assign(documentsState_(ss), { message: owner + " · " + doc + " saved (expires " + show + ")." });
    });
  } catch (err) { console.error("saveDocument", err); return { success: false, message: err.message }; }
}

function deleteDocument(token, id) {
  const s = requireSession_(token, DOC_ROLES);
  try {
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = ss.getSheetByName(DOCUMENTS_SHEET_NAME);
      const cur = readDocuments_(ss).filter(function (d) { return d.id === str_(id); })[0];
      if (!sh || !cur) return { success: false, message: "That document was already removed." };
      sh.deleteRow(cur.rowIndex);
      SpreadsheetApp.flush();
      if (cur.file) { try { DriveApp.getFileById(driveFileId_(cur.file)).setTrashed(true); } catch (e) { /* not ours / already gone */ } }
      auditLog_(cur.kind === "TRUCK" ? TRUCK_LOG_SHEET_NAME : MANPOWER_LOG_SHEET_NAME, cur.owner, "DOCUMENT REMOVED: " + cur.doc, cur.expiryText, "", s);
      return Object.assign(documentsState_(ss), { message: cur.owner + " · " + cur.doc + " removed." });
    });
  } catch (err) { console.error("deleteDocument", err); return { success: false, message: err.message }; }
}

// ---------- Attendance & trip summary for payroll ----------
/** Every time a truck left the yard: [{ t, end, plate, driver }] (driver = name on the STATUS row, else the driver assigned then). */
function allTrips_(ss, fromMs, toMs) {
  const spans = readAssignmentLog_(ss).history.map(function (h) {
    return { key: plateKey_(h.plate), driver: str_(h.driver).toLowerCase().replace(/\s+/g, " "), from: h.from || 0, to: h.to || Infinity };
  });
  const sheet = getSheet_(ss, FLEET_SHEET_NAME);
  const data = readRows_(sheet, Math.max(COLS.FLEET, sheet.getLastColumn()));
  if (!data.length) return [];
  const exitCol = data[0].findIndex(function (h) { return /exit\s*time|time\s*out/i.test(str_(h)); });
  const byPlate = {};
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const plate = str_(r[1]).toUpperCase().replace(/\s+/g, " ");
    const tIn = parseSheetDate_(r[0]);
    if (!plate || !tIn) continue;
    const ev = byPlate[plateKey_(plate)] || (byPlate[plateKey_(plate)] = []);
    const driver = str_(r[2]).toLowerCase().replace(/\s+/g, " ");
    const exitAt = exitCol >= 0 ? parseSheetDate_(r[exitCol]) : null;
    if (!exitAt && str_(r[4]).toUpperCase() === "EXIT" && exitCol < 0) ev.push({ t: tIn.getTime(), out: true, plate: plate, driver: driver });
    else {
      ev.push({ t: tIn.getTime(), out: false });
      if (exitAt) ev.push({ t: exitAt.getTime(), out: true, plate: plate, driver: driver });
    }
  }
  const out = [];
  Object.keys(byPlate).forEach(function (k) {
    const ev = byPlate[k].sort(function (a, b) { return a.t - b.t; });
    for (let i = 0; i < ev.length; i++) {
      if (!ev[i].out) continue;
      const o = ev[i];
      if (o.t < fromMs || o.t > toMs) continue;                       // a trip belongs to the day the truck left
      let back = null;
      for (let j = i + 1; j < ev.length; j++) { if (!ev[j].out) { back = ev[j].t; break; } }
      let driver = o.driver && o.driver !== "-" ? o.driver : "";
      if (!driver) { const sp = spans.filter(function (s) { return s.key === k && o.t >= s.from && o.t <= s.to; })[0]; driver = sp ? sp.driver : ""; }
      if (driver) out.push({ t: o.t, end: back, plate: o.plate, driver: driver });
    }
  });
  return out;
}

/**
 * HR / Admin: one line per employee for a period (max 62 days), for payroll.
 *   daysPresent  days with a Time In at the garage      tripDays  days a truck left the yard with this driver
 *   daysWorked   days with either                       trips     how many times
 *   late / lateMinutes  first Time In of the day later than shiftStart ("HH:mm") + graceMin
 *   hours        time between each Time In and the next Time Out
 * Also returns the daily lines behind the totals.
 */
function getAttendanceSummary(token, fromIso, toIso, shiftStart, graceMin) {
  requireSession_(token, HR_ROLES);
  try {
    const from = parseIsoDate_(fromIso), toDay = parseIsoDate_(toIso);
    if (!from || !toDay) return { success: false, message: "Please pick both dates." };
    const to = new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate(), 23, 59, 59, 999);
    if (to < from) return { success: false, message: "The end date is before the start date." };
    if (to - from > 62 * 864e5) return { success: false, message: "Please pick a range of two months or less." };
    const sm = /^(\d{1,2}):(\d{2})$/.exec(str_(shiftStart) || "08:00");
    if (!sm || Number(sm[1]) > 23 || Number(sm[2]) > 59) return { success: false, message: "Shift start must be a time like 08:00." };
    const shiftMin = Number(sm[1]) * 60 + Number(sm[2]);
    graceMin = Math.max(0, Math.min(240, Number(graceMin) || 0));

    const ss = getSpreadsheet_(), tz = Session.getScriptTimeZone();
    const keyOf = function (v) { return str_(v).toLowerCase().replace(/\s+/g, " "); };
    const people = {};   // nameKey -> { days: { iso: {...} } }
    const person = function (k, shown) { return people[k] || (people[k] = { name: shown, days: {}, open: null }); };
    const dayOf = function (p, iso) { return p.days[iso] || (p.days[iso] = { firstIn: null, lastOut: null, ms: 0, trips: 0, plates: {} }); };

    // gate log: Time In / Time Out at the garage (in time order, so each In pairs with the next Out)
    const log = readRows_(getSheet_(ss, MANPOWER_SHEET_NAME), COLS.MANPOWER_LOG).slice(1)
      .map(function (r) { const d = parseSheetDate_(r[0]); return d ? { t: d.getTime(), d: d, name: str_(r[1]), out: MANPOWER_EXIT_PATTERN.test(str_(r[4])) } : null; })
      .filter(function (x) { return x && x.name && x.t >= from.getTime() - 864e5 && x.t <= to.getTime(); })
      .sort(function (a, b) { return a.t - b.t; });
    log.forEach(function (e) {
      const p = person(keyOf(e.name), e.name.toUpperCase());
      const inRange = e.t >= from.getTime();
      const iso = Utilities.formatDate(e.d, tz, "yyyy-MM-dd");
      if (!e.out) {
        p.open = e.t;
        if (inRange) { const day = dayOf(p, iso); if (day.firstIn === null || e.t < day.firstIn) day.firstIn = e.t; }
      } else {
        if (inRange) {
          const day = dayOf(p, iso);
          if (day.lastOut === null || e.t > day.lastOut) day.lastOut = e.t;
          if (p.open !== null && e.t - p.open <= 24 * 3600e3) day.ms += e.t - Math.max(p.open, from.getTime());
        }
        p.open = null;
      }
    });
    // trips
    allTrips_(ss, from.getTime(), to.getTime()).forEach(function (tr) {
      const p = person(tr.driver, tr.driver.toUpperCase());
      const day = dayOf(p, Utilities.formatDate(new Date(tr.t), tz, "yyyy-MM-dd"));
      day.trips++; day.plates[tr.plate] = true;
    });

    const mp = readManpowerList_(ss).list;
    const info = {};
    mp.forEach(function (m) { info[keyOf(m.colA)] = m; });
    const hm = function (ms) { return ms === null ? "" : Utilities.formatDate(new Date(ms), tz, "HH:mm"); };
    const rows = [], daily = [];
    const keys = {};
    Object.keys(people).forEach(function (k) { keys[k] = true; });
    mp.forEach(function (m) { if (str_(m.status).toLowerCase() !== "inactive") keys[keyOf(m.colA)] = true; });
    Object.keys(keys).forEach(function (k) {
      if (!k) return;
      const p = people[k] || { name: "", days: {} }, m = info[k];
      const sum = { daysPresent: 0, tripDays: 0, daysWorked: 0, trips: 0, late: 0, lateMinutes: 0, ms: 0 };
      Object.keys(p.days).sort().forEach(function (iso) {
        const d = p.days[iso];
        const present = d.firstIn !== null;
        let lateBy = 0;
        if (present) {
          const t = new Date(d.firstIn), mins = Number(Utilities.formatDate(t, tz, "H")) * 60 + Number(Utilities.formatDate(t, tz, "m"));
          if (mins > shiftMin + graceMin) lateBy = mins - shiftMin;
        }
        if (!present && !d.trips && d.lastOut === null) return;
        if (present) sum.daysPresent++;
        if (d.trips) { sum.tripDays++; sum.trips += d.trips; }
        if (present || d.trips) sum.daysWorked++;
        if (lateBy) { sum.late++; sum.lateMinutes += lateBy; }
        sum.ms += d.ms;
        daily.push({ name: m ? str_(m.colA).toUpperCase() : p.name, day: iso, timeIn: hm(d.firstIn), timeOut: hm(d.lastOut), hours: Math.round(d.ms / 36e3) / 100,
                     lateMinutes: lateBy, trips: d.trips, plates: Object.keys(d.plates).join(", ") });
      });
      rows.push({
        empId: m ? str_(m.idNumber) : "", name: m ? str_(m.colA).toUpperCase() : p.name, company: m ? (str_(m.company) || "2C TRUCKING") : "", position: m ? str_(m.colB).toUpperCase() : "",
        listed: !!m, status: m ? str_(m.status) : "NOT ON MANPOWER LIST",
        daysPresent: sum.daysPresent, tripDays: sum.tripDays, daysWorked: sum.daysWorked, trips: sum.trips, late: sum.late, lateMinutes: sum.lateMinutes,
        hours: Math.round(sum.ms / 36e3) / 100
      });
    });
    rows.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    daily.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.day < b.day ? -1 : 1; });
    return { success: true, rows: rows, daily: daily, from: fromIso, to: toIso, shiftStart: (sm[1].length < 2 ? "0" : "") + sm[1] + ":" + sm[2], graceMin: graceMin,
             days: Math.round((toDay.getTime() - from.getTime()) / 864e5) + 1 };
  } catch (err) { console.error("getAttendanceSummary", err); return { success: false, message: err.message }; }
}


// ==========================================
// 14. DRIVER'S LICENSE: READ THE EXPIRY DATE FROM A PHOTO   (v1.2.0)
// ==========================================
/**
 * Run this ONCE in the Apps Script editor after pasting a new Code.gs that needs new permissions
 * (v1.2.0 reads text from photos, which needs "connect to an external service"). It only asks for
 * the permissions; it changes nothing.
 */
function authorizeSystem() {
  try { DriveApp.getRootFolder(); } catch (e) { /* Drive permission */ }
  try { MailApp.getRemainingDailyQuota(); } catch (e) { /* mail permission */ }
  try { GmailApp.getAliases(); } catch (e) { /* Gmail permission */ }
  try { ScriptApp.getProjectTriggers(); } catch (e) { /* triggers permission */ }
  // the photo reader talks to Google Drive directly: check that it is allowed and say exactly what is missing
  let drive = "";
  try {
    const r = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/about?fields=user", { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    drive = r.getResponseCode() < 300 ? "OK" : ocrProblem_(r.getResponseCode() + " " + r.getContentText());
  } catch (e) { drive = ocrProblem_(e.message); }
  const msg = drive === "OK"
    ? "ALL GOOD. Permissions are granted and photo reading is ready. Now deploy: Deploy > Manage deployments > Edit > New version."
    : "Permissions granted, but photo reading is NOT ready yet: " + drive;
  console.log(msg);
  return msg;
}

/**
 * Text printed on a photo, read by Google Drive's built-in OCR: the image is uploaded as a temporary
 * Google Doc (Drive converts it to text), the text is read back and the temporary file is deleted.
 */
function ocrImageText_(base64, mime) {
  const token = ScriptApp.getOAuthToken();
  const boundary = "x2c" + Utilities.getUuid().replace(/-/g, "");
  const meta = JSON.stringify({ name: "2C OCR TEMP " + new Date().toISOString(), mimeType: "application/vnd.google-apps.document" });
  const body = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + meta + "\r\n" +
               "--" + boundary + "\r\nContent-Type: " + mime + "\r\nContent-Transfer-Encoding: base64\r\n\r\n" + base64 + "\r\n--" + boundary + "--";
  const up = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id&ocrLanguage=en", {
    method: "post", contentType: "multipart/related; boundary=" + boundary, payload: body,
    headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true
  });
  if (up.getResponseCode() >= 300) throw new Error("Google could not read the photo (" + up.getResponseCode() + "): " + str_(up.getContentText()).slice(0, 160));
  const id = JSON.parse(up.getContentText()).id;
  try {
    const txt = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + id + "/export?mimeType=text/plain", { headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true });
    if (txt.getResponseCode() >= 300) throw new Error("Google could not return the text (" + txt.getResponseCode() + ").");
    return str_(txt.getContentText());
  } finally {
    try { UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + id, { method: "delete", headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true }); } catch (e) { /* temp file stays in Drive */ }
  }
}

/**
 * Finds the expiry date and license number in the text of a Philippine driver's license.
 * The card prints dates as 2032/01/15; the expiry is the date next to "Expiration", otherwise the
 * latest date on the card (birth date and issue date are earlier). Returns { expiry: "yyyy-MM-dd", number, dates }.
 */
function parseLicenseText_(text) {
  const t = str_(text).replace(/[|]/g, " ");
  const MON = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
  const found = [];
  const add = function (y, m, d, at) {
    y = Number(y); m = Number(m); d = Number(d);
    if (!(y >= 1940 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return;
    found.push({ iso: y + "-" + (m < 10 ? "0" : "") + m + "-" + (d < 10 ? "0" : "") + d, ms: new Date(y, m - 1, d).getTime(), at: at });
  };
  let m;
  const r1 = /(\d{4})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})/g;                 // 2032/01/15
  while ((m = r1.exec(t))) add(m[1], m[2], m[3], m.index);
  const r2 = /(?:^|[^\d\/])(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4})(?!\s*[\/\-.]\s*\d)/g;   // 01/15/2032 (month first)
  while ((m = r2.exec(t))) add(m[3], m[1], m[2], m.index);
  const r3 = /(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?,?\s+(\d{4})/g;                    // 15 Jan 2032
  while ((m = r3.exec(t))) { if (MON[m[2].toUpperCase()]) add(m[3], MON[m[2].toUpperCase()], m[1], m.index); }
  const r4 = /([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/g;                    // Jan 15, 2032
  while ((m = r4.exec(t))) { if (MON[m[1].toUpperCase()]) add(m[3], MON[m[1].toUpperCase()], m[2], m.index); }
  const num = /\b([A-Z]\d{2})\s*-\s*(\d{2})\s*-\s*(\d{6})\b/.exec(t.toUpperCase());
  let expiry = "";
  const key = /expir|valid\s*(until|thru|through|up\s*to)/i.exec(t);
  if (key && found.length) {
    // the date closest after the word; license cards print the labels in one line and the values in the next
    const after = found.filter(function (f) { return f.at > key.index; }).sort(function (a, b) { return a.at - b.at; });
    const sameLine = after.filter(function (f) { return t.slice(key.index, f.at).indexOf("\n") === -1; })[0];
    if (sameLine) expiry = sameLine.iso;
  }
  if (!expiry && found.length) expiry = found.slice().sort(function (a, b) { return b.ms - a.ms; })[0].iso;   // the latest date on the card
  const uniq = {};
  found.forEach(function (f) { uniq[f.iso] = true; });
  return { expiry: expiry, number: num ? num[1] + "-" + num[2] + "-" + num[3] : "", dates: Object.keys(uniq).sort() };
}

/** Turns Google's refusal into the step that fixes it. */
function ocrProblem_(text) {
  const m = str_(text);
  if (/has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED|Enable it by visiting/i.test(m))
    return "The Drive API is switched off for this script. In the Apps Script editor: left side, Services (+) > Drive API > Add. Then deploy a New version.";
  if (/do not have permission to call UrlFetchApp|script\.external_request|Authorization is required|authorization is required to perform/i.test(m))
    return "Reading photos is not authorized yet. In the Apps Script editor choose authorizeSystem, click Run and accept the prompts. Then deploy a New version.";
  if (/insufficient|ACCESS_TOKEN_SCOPE|insufficientPermissions|\b403\b|\b401\b/i.test(m))
    return "Google refused the request (" + m.replace(/\s+/g, " ").slice(0, 120) + "). In the Apps Script editor run authorizeSystem again and accept every prompt; if it still fails, add Services (+) > Drive API.";
  return "";
}

/** Documents form: reads the expiry date (and license number) from an uploaded photo of a driver's license. */
function readLicensePhoto(token, payload) {
  requireSession_(token, DOC_ROLES);
  try {
    payload = payload || {};
    const mime = str_(payload.fileMime).toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(mime) && mime !== "application/pdf") return { success: false, message: "Only a photo or PDF can be read." };
    const data = str_(payload.fileData);
    if (!data || data.length > 11 * 1024 * 1024) return { success: false, message: "The photo is too big to read." };
    const text = ocrImageText_(data, mime);
    const got = parseLicenseText_(text);
    if (!got.expiry) return { success: false, message: "No date could be read from the photo. Please type the expiry date.", number: got.number };
    return { success: true, expiry: got.expiry, number: got.number, dates: got.dates,
             message: "Expiry date read from the photo: " + got.expiry + ". Please check it against the card before saving." };
  } catch (err) {
    console.error("readLicensePhoto", err);
    const m = str_(err.message), fix = ocrProblem_(m);
    return { success: false, needsSetup: !!fix, message: fix
      ? fix + " Type the expiry date for now."
      : "The date could not be read (" + m.slice(0, 140) + "). Please type the expiry date." };
  }
}


// ==========================================
// 15. ARCHIVE OLD GATE RECORDS   (v1.3.0)
// ==========================================
// The gate sheets are read on every refresh, so they must not grow forever. Rows older than
// ARCHIVE_AFTER_DAYS are copied to "<SHEET> ARCHIVE" and removed from the working sheet.
// The newest row of every truck / person is always kept, so nobody "disappears" from the yard.
const ARCHIVE_AFTER_DAYS = 365;
const ARCHIVE_SHEETS = [
  { name: FLEET_SHEET_NAME, label: "Truck gate log", keyCol: 1, key: function (v) { return plateKey_(v); } },
  { name: MANPOWER_SHEET_NAME, label: "Employee time in / out", keyCol: 1, key: function (v) { return str_(v).toLowerCase().replace(/\s+/g, " "); } },
  { name: VISITOR_STATUS_SHEET_NAME, label: "Visitor log", keyCol: 1, key: function (v) { return str_(v).toLowerCase().replace(/\s+/g, " "); } }
];

/** Which rows of one sheet are old enough to archive: { rows: [1-based row numbers], total, lastCol }. */
function archivePlan_(sheet, cfg, cutoffMs) {
  const lastRow = sheet.getLastRow(), lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow < 2) return { rows: [], total: 0, lastCol: lastCol, data: [] };
  const data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const newest = {};   // key -> row index of its newest dated row
  const when = [];
  for (let i = 1; i < data.length; i++) {
    const d = parseSheetDate_(data[i][0]);
    when[i] = d ? d.getTime() : null;
    const k = cfg.key(data[i][cfg.keyCol]);
    if (k && when[i] !== null && (newest[k] === undefined || when[i] >= when[newest[k]])) newest[k] = i;
  }
  const keep = {};
  Object.keys(newest).forEach(function (k) { keep[newest[k]] = true; });
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    if (when[i] !== null && when[i] < cutoffMs && !keep[i]) rows.push(i + 1);
  }
  return { rows: rows, total: lastRow - 1, lastCol: lastCol, data: data };
}

function archiveState_() {
  const ss = getSpreadsheet_(), cutoff = Date.now() - ARCHIVE_AFTER_DAYS * 864e5;
  const sheets = ARCHIVE_SHEETS.map(function (cfg) {
    const sh = ss.getSheetByName(cfg.name);
    if (!sh) return { name: cfg.name, label: cfg.label, total: 0, old: 0, archived: 0 };
    const plan = archivePlan_(sh, cfg, cutoff), arc = ss.getSheetByName(cfg.name + " ARCHIVE");
    return { name: cfg.name, label: cfg.label, total: plan.total, old: plan.rows.length, archived: arc ? Math.max(arc.getLastRow() - 1, 0) : 0 };
  });
  return { success: true, sheets: sheets, days: ARCHIVE_AFTER_DAYS, cutoff: cutoff,
           last: PropertiesService.getScriptProperties().getProperty("ARCHIVE_LAST") || "" };
}

/** Admin → History: how many rows are older than a year. */
function getArchiveStatus(token) {
  requireSession_(token);
  try { return archiveState_(); } catch (err) { console.error("getArchiveStatus", err); return { success: false, message: err.message }; }
}

/** Copies the old rows to the archive sheets, then removes them. Returns how many rows moved. */
function archiveOldRows_(by) {
  const ss = getSpreadsheet_(), cutoff = Date.now() - ARCHIVE_AFTER_DAYS * 864e5;
  let moved = 0;
  const parts = [];
  ARCHIVE_SHEETS.forEach(function (cfg) {
    const sh = ss.getSheetByName(cfg.name);
    if (!sh) return;
    const plan = archivePlan_(sh, cfg, cutoff);
    if (!plan.rows.length) return;
    const arcName = cfg.name + " ARCHIVE";
    let arc = ss.getSheetByName(arcName);
    if (!arc) { arc = ss.insertSheet(arcName); arc.getRange(1, 1, 1, plan.lastCol).setValues([plan.data[0]]).setFontWeight("bold"); arc.setFrozenRows(1); }
    if (arc.getMaxColumns() < plan.lastCol) arc.insertColumnsAfter(arc.getMaxColumns(), plan.lastCol - arc.getMaxColumns());
    // 1) copy first: nothing is removed unless the copy is written
    const out = plan.rows.map(function (n) { return plan.data[n - 1]; });
    arc.getRange(arc.getLastRow() + 1, 1, out.length, plan.lastCol).setValues(out);
    SpreadsheetApp.flush();
    // 2) remove from the bottom up, one block of neighbouring rows at a time (rows the guards add meanwhile go below and are not touched)
    let end = plan.rows.length - 1;
    while (end >= 0) {
      let start = end;
      while (start > 0 && plan.rows[start - 1] === plan.rows[start] - 1) start--;
      sh.deleteRows(plan.rows[start], end - start + 1);
      end = start - 1;
    }
    moved += out.length;
    parts.push(cfg.label + ": " + out.length);
  });
  if (moved) {
    SpreadsheetApp.flush();
    invalidateDashboard_();
    PropertiesService.getScriptProperties().setProperty("ARCHIVE_LAST", fmtWhen_(Date.now()) + " — " + parts.join(", ") + " (by " + by + ")");
  }
  return { moved: moved, parts: parts };
}

/** Admin → History → Archive now. */
function archiveOldRecords(token) {
  const s = requireSession_(token);
  try {
    return withLock_(function () {
      const r = archiveOldRows_(whoOf_(s));
      if (r.moved) auditLog_(USER_LOG_SHEET_NAME, "ARCHIVE", "OLD RECORDS ARCHIVED", "", r.parts.join(", "), s);
      return Object.assign(archiveState_(), { message: r.moved ? r.moved + " old rows moved to the archive sheets (" + r.parts.join(", ") + ")." : "Nothing is older than " + ARCHIVE_AFTER_DAYS + " days." });
    });
  } catch (err) { console.error("archiveOldRecords", err); return { success: false, message: err.message }; }
}

/** Called by the daily trigger: archives once a month (on the 1st), when the scheduled emails are on. */
function monthlyArchive_() {
  if (new Date().getDate() !== 1) return;
  try { withLock_(function () { archiveOldRows_("AUTOMATIC (monthly)"); }); } catch (err) { console.error("monthlyArchive_", err); }
}


// ==========================================
// 16. NIGHTLY BACKUP OF THE SPREADSHEET   (v1.4.0)
// ==========================================
// A full copy of the DATABASE spreadsheet is saved every night in a Drive folder; the newest
// BACKUP_KEEP copies are kept, older ones go to the Drive trash (Google empties it after 30 days).
const BACKUP_FOLDER_NAME = "2C DASHBOARD BACKUPS";
const BACKUP_PREFIX = "2C DATABASE BACKUP ";
const BACKUP_KEEP = 30;
const BACKUP_HOUR = 1;   // 1 AM

function backupFolder_() {
  const props = PropertiesService.getScriptProperties(), id = props.getProperty("BACKUP_FOLDER_ID");
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* removed: make a new one */ } }
  const made = DriveApp.createFolder(BACKUP_FOLDER_NAME);
  props.setProperty("BACKUP_FOLDER_ID", made.getId());
  return made;
}
/** Backup copies in the folder, newest first: [{ id, name, created, url }]. */
function backupList_(folder) {
  const out = [], it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (str_(f.getName()).indexOf(BACKUP_PREFIX) !== 0) continue;
    out.push({ id: f.getId(), name: f.getName(), created: f.getDateCreated().getTime(), url: f.getUrl() });
  }
  return out.sort(function (a, b) { return b.created - a.created; });
}
/** Makes one backup copy now and trims the folder to BACKUP_KEEP copies. */
function makeBackup_(by) {
  const ss = getSpreadsheet_(), folder = backupFolder_();
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm");
  const copy = DriveApp.getFileById(ss.getId()).makeCopy(BACKUP_PREFIX + stamp, folder);
  const list = backupList_(folder);
  let removed = 0;
  list.slice(BACKUP_KEEP).forEach(function (b) { try { DriveApp.getFileById(b.id).setTrashed(true); removed++; } catch (e) { console.error("backup trim", e); } });
  PropertiesService.getScriptProperties().setProperty("BACKUP_LAST", JSON.stringify({ at: Date.now(), name: copy.getName(), by: by, ok: true }));
  return { name: copy.getName(), kept: Math.min(list.length, BACKUP_KEEP), removed: removed };
}
function backupState_() {
  const props = PropertiesService.getScriptProperties();
  let on = false, setupNeeded = false, list = [], folderUrl = "", last = null;
  try { on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === "runNightlyBackup"; }); } catch (e) { setupNeeded = true; }
  try { last = JSON.parse(props.getProperty("BACKUP_LAST") || "null"); } catch (e) { last = null; }
  try {
    const id = props.getProperty("BACKUP_FOLDER_ID");
    if (id) { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) { folderUrl = f.getUrl(); list = backupList_(f); } }
  } catch (e) { console.error("backupState_", e); }
  return { success: true, on: on, setupNeeded: setupNeeded, keep: BACKUP_KEEP, hour: BACKUP_HOUR, folderUrl: folderUrl, last: last,
           count: list.length, backups: list.slice(0, 10).map(function (b) { return { name: b.name, created: b.created, url: b.url }; }) };
}

/** Admin → History → Backups. */
function getBackupStatus(token) {
  requireSession_(token);
  try { return backupState_(); } catch (err) { console.error("getBackupStatus", err); return { success: false, message: err.message }; }
}
/** Admin: turn the nightly backup on or off. */
function setBackupsOn(token, on) {
  const s = requireSession_(token);
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "runNightlyBackup") ScriptApp.deleteTrigger(t); });
    if (on) ScriptApp.newTrigger("runNightlyBackup").timeBased().everyDays(1).atHour(BACKUP_HOUR).create();
    auditLog_(USER_LOG_SHEET_NAME, "BACKUP", on ? "NIGHTLY BACKUP TURNED ON" : "NIGHTLY BACKUP TURNED OFF", "", "", s);
    return Object.assign(backupState_(), { message: on ? "Nightly backup is ON (every night around " + BACKUP_HOUR + ":00 AM)." : "Nightly backup is OFF." });
  } catch (err) {
    console.error("setBackupsOn", err);
    return { success: false, message: "Could not change the schedule: " + err.message + (/permission|authoriz/i.test(err.message) ? " — in the Apps Script editor add the script.scriptapp line to appsscript.json and run authorizeSystem once." : "") };
  }
}
/** Admin: make a backup copy right now. */
function backupNow(token) {
  const s = requireSession_(token);
  try {
    const r = makeBackup_(whoOf_(s));
    auditLog_(USER_LOG_SHEET_NAME, "BACKUP", "BACKUP MADE", "", r.name, s);
    return Object.assign(backupState_(), { message: "Backup saved: " + r.name + " (" + r.kept + " kept" + (r.removed ? ", " + r.removed + " old removed" : "") + ")." });
  } catch (err) { console.error("backupNow", err); return { success: false, message: "The backup could not be made: " + err.message }; }
}
/** Trigger: every night. A failed backup is recorded, and the people who get the morning summary are told. */
function runNightlyBackup(e) {
  if (!isOurTrigger_(e)) return;
  try { makeBackup_("AUTOMATIC (nightly)"); }
  catch (err) {
    console.error("runNightlyBackup", err);
    PropertiesService.getScriptProperties().setProperty("BACKUP_LAST", JSON.stringify({ at: Date.now(), name: "", by: "AUTOMATIC (nightly)", ok: false, error: str_(err.message).slice(0, 200) }));
    try {
      const to = recipientsFor_(getSpreadsheet_(), "summary");
      if (to.length) {
        const html = brandMail_("NIGHTLY BACKUP FAILED", "<p>Last night's backup of the DATABASE spreadsheet could not be made:</p><p><b>" + htmlEsc_(str_(err.message)) + "</b></p><p>Open History in the dashboard and press <b>Back up now</b>.</p>");
        MailApp.sendEmail({ to: to.join(","), subject: "Nightly backup FAILED", htmlBody: html, body: htmlToText_(html) });
      }
    } catch (e2) { console.error("backup failure mail", e2); }
  }
}


// ==========================================
// 17. MAINTENANCE SCHEDULE (preventive maintenance by date and / or odometer)   (v1.4.0)
// ==========================================
// One row per truck + job. A job is due when the days since it was last done reach EVERY DAYS, or the
// km driven since then reach EVERY KM (whichever comes first). The truck's current odometer is the
// reading of its latest refuel on the FUEL sheet.
const PM_SHEET_NAME = "MAINTENANCE SCHEDULE";
const PM_HEADERS = ["ID", "PLATE", "JOB", "EVERY KM", "EVERY DAYS", "LAST DONE DATE", "LAST DONE ODOMETER", "REMARKS", "UPDATED AT", "UPDATED BY"];
const PM_DONE_SHEET_NAME = "MAINTENANCE DONE LOG";
const PM_DONE_HEADERS = ["DONE DATE", "PLATE", "JOB", "ODOMETER", "REMARKS", "RECORDED AT", "RECORDED BY"];
const PM_JOBS = ["CHANGE OIL", "OIL FILTER", "FUEL FILTER", "AIR FILTER", "GREASING", "TIRE ROTATION / CHECK", "BRAKE CHECK", "BATTERY CHECK", "COOLANT", "TRANSMISSION / DIFFERENTIAL OIL", "GENERAL CHECK-UP", "OTHER"];

/** plateKey -> { odo, ts } from the newest refuel that has an odometer reading. */
function currentOdometers_(fuel) {
  const out = {};
  ((fuel || {}).rows || []).forEach(function (r) {
    if (!r.plateKey || r.odometer === null || r.odometer === undefined || !r.ts || r.flag === "CHECK_ODOMETER") return;
    if (!out[r.plateKey] || r.ts > out[r.plateKey].ts) out[r.plateKey] = { odo: r.odometer, ts: r.ts };
  });
  return out;
}

/** The schedule with what is due, most urgent first. */
function readPmSchedule_(ss, fuel, st) {
  const sh = ss.getSheetByName(PM_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return [];
  st = st || alertSettings_();
  const tz = Session.getScriptTimeZone();
  const today = parseIsoDate_(Utilities.formatDate(new Date(), tz, "yyyy-MM-dd")).getTime();
  const odos = currentOdometers_(fuel);
  const data = sh.getRange(2, 1, sh.getLastRow() - 1, PM_HEADERS.length).getValues();
  const out = [];
  data.forEach(function (r, i) {
    if (!str_(r[0]) || !str_(r[1])) return;
    const plate = str_(r[1]).toUpperCase().replace(/\s+/g, " "), everyKm = toNumber_(r[3]) || 0, everyDays = toNumber_(r[4]) || 0;
    const d = parseSheetDate_(r[5]), lastIso = d ? Utilities.formatDate(d, tz, "yyyy-MM-dd") : "", lastMs = lastIso ? parseIsoDate_(lastIso).getTime() : null;
    const lastOdo = toNumber_(r[6]);
    const cur = odos[plateKey_(plate)] || null;
    let daysLeft = null, kmLeft = null, dueIso = "", dueKm = null;
    if (everyDays > 0 && lastMs !== null) {
      const due = lastMs + everyDays * 864e5;
      daysLeft = Math.round((due - today) / 864e5);
      dueIso = Utilities.formatDate(new Date(due + 43200000), tz, "yyyy-MM-dd");
    }
    if (everyKm > 0 && lastOdo !== null) {
      dueKm = lastOdo + everyKm;
      if (cur) kmLeft = Math.round(dueKm - cur.odo);
    }
    let state = "OK";
    if ((everyDays > 0 && lastMs === null) || (everyKm > 0 && lastOdo === null) || (!everyDays && !everyKm)) state = "NOT SET";
    if ((daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0)) state = "OVERDUE";
    else if (state !== "NOT SET" && ((daysLeft !== null && daysLeft <= st.pmWarnDays) || (kmLeft !== null && kmLeft <= st.pmWarnKm))) state = "DUE SOON";
    const parts = [];
    if (daysLeft !== null) parts.push(daysLeft < 0 ? (-daysLeft) + " days overdue" : daysLeft === 0 ? "today" : "in " + daysLeft + " days");
    if (kmLeft !== null) parts.push(kmLeft < 0 ? (-kmLeft) + " km overdue" : "in " + kmLeft + " km");
    else if (dueKm !== null) parts.push("at " + dueKm + " km (no odometer reading yet)");
    const lastParts = [];
    if (lastIso) lastParts.push(Utilities.formatDate(d, tz, "MMM d, yyyy"));
    if (lastOdo !== null) lastParts.push(lastOdo + " km");
    out.push({
      rowIndex: i + 2, id: str_(r[0]), plate: plate, task: str_(r[2]).toUpperCase(), everyKm: everyKm, everyDays: everyDays,
      lastIso: lastIso, lastOdo: lastOdo === null ? "" : lastOdo, remarks: str_(r[7]), updatedBy: str_(r[9]),
      curOdo: cur ? cur.odo : null, curOdoAt: cur ? cur.ts : 0, daysLeft: daysLeft, kmLeft: kmLeft, dueIso: dueIso, dueKm: dueKm,
      state: state, dueText: parts.join(" / ") || "-", lastText: lastParts.join(" · ") || "never recorded"
    });
  });
  const rank = { "OVERDUE": 0, "DUE SOON": 1, "NOT SET": 2, "OK": 3 };
  const urgency = function (t) { return Math.min(t.daysLeft === null ? 1e9 : t.daysLeft, t.kmLeft === null ? 1e9 : t.kmLeft / 50); };
  return out.sort(function (a, b) { return (rank[a.state] - rank[b.state]) || (urgency(a) - urgency(b)) || (a.plate < b.plate ? -1 : a.plate > b.plate ? 1 : 0); });
}

function pmState_(ss) {
  const st = alertSettings_();
  let fuel = null, trucks = [];
  try { fuel = readFuel_(ss, []); } catch (e) { console.error("pm: fuel", e); }
  try { trucks = readPlates_(ss).list.map(function (t) { return t.plate; }); } catch (e) { console.error("pm: trucks", e); }
  const odos = currentOdometers_(fuel), odo = {};
  trucks.forEach(function (p) { const c = odos[plateKey_(p)]; if (c) odo[p] = c.odo; });
  return { success: true, tasks: readPmSchedule_(ss, fuel, st), jobs: PM_JOBS, trucks: trucks, odometers: odo, warnDays: st.pmWarnDays, warnKm: st.pmWarnKm };
}

/** Maintenance Schedule tab (Admin, Maintenance). */
function getPmSchedule(token) {
  requireSession_(token, MAINT_ROLES);
  try { return pmState_(getSpreadsheet_()); } catch (err) { console.error("getPmSchedule", err); return { success: false, message: err.message }; }
}

/**
 * Adds a job (no id) or changes one. payload = { id, plate ("ALL" = every truck that doesn't have this job yet),
 * task, everyKm, everyDays, lastDate: "yyyy-MM-dd", lastOdo, remarks }
 */
function savePmTask(token, payload) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    payload = payload || {};
    const task = str_(payload.task).toUpperCase().replace(/\s+/g, " ").slice(0, 60);
    if (!task) return { success: false, message: "Choose the job." };
    const everyKm = toNumber_(payload.everyKm) || 0, everyDays = toNumber_(payload.everyDays) || 0;
    if (everyKm < 0 || everyDays < 0 || everyKm > 500000 || everyDays > 3650) return { success: false, message: "Check the interval." };
    if (!everyKm && !everyDays) return { success: false, message: "Set how often: every so many km, every so many days, or both." };
    const lastDate = str_(payload.lastDate) ? parseIsoDate_(payload.lastDate) : null;
    if (str_(payload.lastDate) && !lastDate) return { success: false, message: "The last-done date is not a valid date." };
    if (lastDate && lastDate.getTime() > Date.now()) return { success: false, message: "The last-done date cannot be in the future." };
    const lastOdo = str_(payload.lastOdo) === "" ? "" : toNumber_(payload.lastOdo);
    if (lastOdo === null || lastOdo < 0) return { success: false, message: "The last-done odometer must be a number." };
    const remarks = str_(payload.remarks).slice(0, 200), id = str_(payload.id);
    const plateIn = str_(payload.plate).toUpperCase().replace(/\s+/g, " ");
    if (!plateIn) return { success: false, message: "Choose the truck." };
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = logSheet_(ss, PM_SHEET_NAME, PM_HEADERS);
      const cur = readPmSchedule_(ss, null, alertSettings_());
      const has = function (plate) { return cur.some(function (t) { return t.id !== id && plateKey_(t.plate) === plateKey_(plate) && t.task === task; }); };
      const who = whoOf_(s), now = new Date();
      if (id) {
        const row = cur.filter(function (t) { return t.id === id; })[0];
        if (!row) return { success: false, message: "That job was removed. Please refresh." };
        if (has(plateIn)) return { success: false, message: plateIn + " already has " + task + " on the schedule." };
        sh.getRange(row.rowIndex, 1, 1, PM_HEADERS.length).setValues([[id, plateIn, task, everyKm || "", everyDays || "", lastDate || "", lastOdo, remarks, now, who]]);
        auditLog_(TRUCK_LOG_SHEET_NAME, plateIn, "SCHEDULE: " + task, pmEvery_(row.everyKm, row.everyDays), pmEvery_(everyKm, everyDays), s);
      } else {
        const plates = plateIn === "ALL" ? readPlates_(ss).list.map(function (t) { return t.plate; }).filter(function (p) { return !has(p); }) : [plateIn];
        if (plateIn !== "ALL" && has(plateIn)) return { success: false, message: plateIn + " already has " + task + " on the schedule. Edit that one instead." };
        if (!plates.length) return { success: false, message: "Every truck already has " + task + " on the schedule." };
        const rows = plates.map(function (p) { return [Utilities.getUuid().slice(0, 8), p, task, everyKm || "", everyDays || "", lastDate || "", lastOdo, remarks, now, who]; });
        sh.getRange(sh.getLastRow() + 1, 1, rows.length, PM_HEADERS.length).setValues(rows);
        auditLog_(TRUCK_LOG_SHEET_NAME, plateIn === "ALL" ? "ALL TRUCKS (" + plates.length + ")" : plateIn, "SCHEDULE ADDED: " + task, "", pmEvery_(everyKm, everyDays), s);
      }
      sh.getRange(2, 6, Math.max(sh.getLastRow() - 1, 1), 1).setNumberFormat("mm/dd/yyyy");
      SpreadsheetApp.flush();
      return Object.assign(pmState_(ss), { message: task + " saved for " + (plateIn === "ALL" ? "all trucks" : plateIn) + "." });
    });
  } catch (err) { console.error("savePmTask", err); return { success: false, message: err.message }; }
}
function pmEvery_(km, days) { return [km ? "every " + km + " km" : "", days ? "every " + days + " days" : ""].filter(Boolean).join(" / ") || "-"; }

/** The job was done: sets "last done" to that date and odometer, and keeps a line in the MAINTENANCE DONE LOG. */
function markPmDone(token, id, payload) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    payload = payload || {};
    const date = parseIsoDate_(payload.date);
    if (!date) return { success: false, message: "Pick the date the job was done." };
    if (date.getTime() > Date.now()) return { success: false, message: "The date cannot be in the future." };
    const odo = str_(payload.odometer) === "" ? "" : toNumber_(payload.odometer);
    if (odo === null || odo < 0) return { success: false, message: "The odometer must be a number." };
    const remarks = str_(payload.remarks).slice(0, 200);
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = ss.getSheetByName(PM_SHEET_NAME);
      const row = readPmSchedule_(ss, null, alertSettings_()).filter(function (t) { return t.id === str_(id); })[0];
      if (!sh || !row) return { success: false, message: "That job was removed. Please refresh." };
      if (row.everyKm && odo === "") return { success: false, message: "This job is counted by km: type the odometer reading when it was done." };
      sh.getRange(row.rowIndex, 6, 1, 2).setValues([[date, odo]]);
      sh.getRange(row.rowIndex, 9, 1, 2).setValues([[new Date(), whoOf_(s)]]);
      sh.getRange(row.rowIndex, 6).setNumberFormat("mm/dd/yyyy");
      logSheet_(ss, PM_DONE_SHEET_NAME, PM_DONE_HEADERS).appendRow([date, row.plate, row.task, odo, remarks, new Date(), whoOf_(s)]);
      SpreadsheetApp.flush();
      auditLog_(TRUCK_LOG_SHEET_NAME, row.plate, "MAINTENANCE DONE: " + row.task, row.lastText, Utilities.formatDate(date, Session.getScriptTimeZone(), "MMM d, yyyy") + (odo === "" ? "" : " · " + odo + " km"), s);
      return Object.assign(pmState_(ss), { message: row.plate + " · " + row.task + " marked done." });
    });
  } catch (err) { console.error("markPmDone", err); return { success: false, message: err.message }; }
}

function deletePmTask(token, id) {
  const s = requireSession_(token, MAINT_ROLES);
  try {
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = ss.getSheetByName(PM_SHEET_NAME);
      const row = readPmSchedule_(ss, null, alertSettings_()).filter(function (t) { return t.id === str_(id); })[0];
      if (!sh || !row) return { success: false, message: "That job was already removed." };
      sh.deleteRow(row.rowIndex);
      SpreadsheetApp.flush();
      auditLog_(TRUCK_LOG_SHEET_NAME, row.plate, "SCHEDULE REMOVED: " + row.task, pmEvery_(row.everyKm, row.everyDays), "", s);
      return Object.assign(pmState_(ss), { message: row.plate + " · " + row.task + " removed from the schedule." });
    });
  } catch (err) { console.error("deletePmTask", err); return { success: false, message: err.message }; }
}


// ==========================================
// 18. CHAT (group chat for everyone + private chats between users)   (v1.5.0)
// ==========================================
// Messages live in the CHAT sheet. Chats are named by a key: "ALL" (everyone) or
// "DM:<email a>|<email b>" (the two emails in alphabetical order). What each user has read is
// kept in Script Properties. A counter in the cache ("chat_gen") changes on every new message,
// so a page that is only checking for news gets its answer without the sheet being read.
const CHAT_SHEET_NAME = "CHAT";
const CHAT_HEADERS = ["ID", "TIMESTAMP", "CHAT", "FROM EMAIL", "FROM NAME", "TEXT", "DELETED"];
const CHAT_ALL = "ALL";
const CHAT_MAX_TEXT = 2000;
const CHAT_READ_ROWS = 3000;      // newest rows looked at for lists and unread counts
const CHAT_PAGE = 100;            // messages sent to the page for the open chat
const CHAT_ONLINE_SECONDS = 75;   // a user counts as online this long after their page last checked in

function chatGen_() { return CacheService.getScriptCache().get("chat_gen") || "0"; }
function chatBump_() { CacheService.getScriptCache().put("chat_gen", Utilities.getUuid().slice(0, 8), SESSION_SECONDS); }
function chatDmKey_(a, b) { const x = [str_(a).toLowerCase(), str_(b).toLowerCase()].sort(); return "DM:" + x[0] + "|" + x[1]; }
/** May this user see this chat? */
function chatAllowed_(key, email) {
  if (key === CHAT_ALL) return true;
  if (key.indexOf("AI:") === 0) return key === "AI:" + email;   // each user's own conversation with the assistant
  if (key.indexOf("DM:") !== 0) return false;
  const p = key.slice(3).split("|");
  return p.length === 2 && p[0] !== p[1] && (p[0] === email || p[1] === email);
}
function chatReadKey_(email) { return "CR_" + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, "chatread:" + email, Utilities.Charset.UTF_8)).slice(0, 24); }
function chatReadMap_(email) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(chatReadKey_(email)) || "{}") || {}; } catch (e) { return {}; }
}
/** Dashboard users who can chat: [{ email, name, account, photo }]. */
function chatPeople_(ss) {
  return readRows_(getSheet_(ss, USERS_SHEET_NAME), COLS.USERS).slice(1)
    .filter(function (r) { return str_(r[0]) && DASHBOARD_ROLES.indexOf(str_(r[2]).toLowerCase()) !== -1; })
    .map(function (r) { const e = str_(r[0]).toLowerCase(); return { email: e, name: str_(r[5]) || e.split("@")[0], account: str_(r[2]), photo: str_(r[6]) }; });
}
/** The newest CHAT_READ_ROWS messages, oldest first: [{ id, ts, chat, from, name, text, deleted }]. */
function chatRows_(ss) {
  const sh = ss.getSheetByName(CHAT_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return [];
  const last = sh.getLastRow(), n = Math.min(CHAT_READ_ROWS, last - 1);
  return sh.getRange(last - n + 1, 1, n, CHAT_HEADERS.length).getValues().map(function (r, i) {
    const d = r[1] instanceof Date ? r[1] : parseSheetDate_(r[1]);
    return { row: last - n + 1 + i, id: str_(r[0]), ts: d ? d.getTime() : 0, chat: str_(r[2]), from: str_(r[3]).toLowerCase(), name: str_(r[4]), text: str_(r[5]), deleted: !!str_(r[6]) };
  }).filter(function (m) { return m.id && m.ts; });
}

/**
 * The page's regular check. knownGen = the counter the page last saw; openChat = the chat on screen ("" = none).
 * Nothing new -> { unchanged: true }. Otherwise the chat list with unread counts, who is online, and
 * the messages of the open chat (which is then marked as read).
 */
function chatSync(token, knownGen, openChat) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    const me = str_(s.email).toLowerCase(), cache = CacheService.getScriptCache();
    cache.put("chat_on_" + me, "1", CHAT_ONLINE_SECONDS);
    const gen = chatGen_();
    openChat = str_(openChat);
    if (openChat && !chatAllowed_(openChat, me)) openChat = "";
    if (knownGen && str_(knownGen) === gen + "|" + openChat) return { success: true, unchanged: true };

    const ss = getSpreadsheet_(), rows = chatRows_(ss).filter(function (m) { return chatAllowed_(m.chat, me); });
    const people = chatPeople_(ss).filter(function (p) { return p.email !== me; });
    const online = cache.getAll(people.map(function (p) { return "chat_on_" + p.email; }));
    let read = chatReadMap_(me);

    // mark the open chat as read up to its newest message
    if (openChat) {
      const newest = rows.filter(function (m) { return m.chat === openChat; }).reduce(function (a, m) { return Math.max(a, m.ts); }, 0);
      if (newest > (Number(read[openChat]) || 0)) {
        read[openChat] = newest;
        PropertiesService.getScriptProperties().setProperty(chatReadKey_(me), JSON.stringify(read));
        if (openChat.indexOf("DM:") === 0) chatBump_();   // the other person's page shows "seen"
      }
    }
    const byChat = {};
    rows.forEach(function (m) {
      const c = byChat[m.chat] || (byChat[m.chat] = { last: null, unread: 0 });
      if (!m.deleted) c.last = m;
      if (!m.deleted && m.from !== me && m.ts > (Number(read[m.chat]) || 0)) c.unread++;
    });
    const brief = function (m) { return m ? { text: m.text.slice(0, 80), ts: m.ts, mine: m.from === me, name: m.name } : null; };
    const chats = [{ key: CHAT_ALL, title: "Everyone", kind: "group", members: people.length + 1,
                     last: brief((byChat[CHAT_ALL] || {}).last), unread: (byChat[CHAT_ALL] || {}).unread || 0 }];
    people.forEach(function (p) {
      const key = chatDmKey_(me, p.email), c = byChat[key] || {};
      chats.push({ key: key, title: p.name, kind: "dm", email: p.email, account: p.account, photo: p.photo, online: !!online["chat_on_" + p.email],
                   last: brief(c.last), unread: c.unread || 0 });
    });
    const aiKey = "AI:" + me, aiC = byChat[aiKey] || {};
    chats.push({ key: aiKey, title: "Ask AI", kind: "ai", ready: aiReady_(), last: brief(aiC.last), unread: aiC.unread || 0 });
    chats.sort(function (a, b) { return ((b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0)) || (a.kind === "group" ? -1 : b.kind === "group" ? 1 : a.kind === "ai" ? -1 : b.kind === "ai" ? 1 : a.title < b.title ? -1 : 1); });

    const out = { success: true, gen: chatGen_() + "|" + openChat, me: me, chats: chats,
                  unread: chats.reduce(function (n, c) { return n + c.unread; }, 0) };
    if (openChat) {
      out.open = openChat;
      out.messages = rows.filter(function (m) { return m.chat === openChat; }).slice(-CHAT_PAGE).map(function (m) {
        return { id: m.id, ts: m.ts, from: m.from, name: m.name, text: m.deleted ? "" : m.text, deleted: m.deleted, mine: m.from === me };
      });
      if (openChat.indexOf("DM:") === 0) {
        const other = openChat.slice(3).split("|").filter(function (e) { return e !== me; })[0];
        out.peerRead = Number(chatReadMap_(other)[openChat]) || 0;   // for the "seen" ticks
      }
    }
    return out;
  } catch (err) { console.error("chatSync", err); return { success: false, message: err.message }; }
}

/** Sends a message to "ALL" or to a private chat (key from chatSync, or "TO:<email>" to start one). */
function chatSend(token, chatKey, text) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    const me = str_(s.email).toLowerCase();
    text = str_(text).replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
    if (!text) return { success: false, message: "Type a message first." };
    if (text.length > CHAT_MAX_TEXT) return { success: false, message: "The message is too long (max " + CHAT_MAX_TEXT + " characters)." };
    let key = str_(chatKey);
    const ss = getSpreadsheet_();
    if (key.indexOf("AI:") === 0) {
      if (!chatAllowed_(key, me)) return { success: false, message: "You can't send to that chat." };
      return aiChat_(s, key, text);
    }
    if (key !== CHAT_ALL) {
      if (!chatAllowed_(key, me)) return { success: false, message: "You can't send to that chat." };
      const other = key.slice(3).split("|").filter(function (e) { return e !== me; })[0];
      if (!chatPeople_(ss).some(function (p) { return p.email === other; })) return { success: false, message: "That user no longer has an account." };
    }
    // a simple brake: 20 messages a minute per person
    const cache = CacheService.getScriptCache(), slot = "chat_rate_" + me + "_" + Math.floor(Date.now() / 60000), used = Number(cache.get(slot) || 0) + 1;
    cache.put(slot, String(used), 120);
    if (used > 20) return { success: false, message: "You are sending too fast. Wait a moment." };
    const id = Utilities.getUuid().slice(0, 12), now = new Date();
    withLock_(function () {
      const sh = logSheet_(ss, CHAT_SHEET_NAME, CHAT_HEADERS);
      // a leading ' keeps Sheets from treating "=..." or "+..." as a formula
      sh.appendRow([id, now, key, me, str_(s.nickname) || me.split("@")[0], /^[=+\-@]/.test(text) ? "'" + text : text, ""]);
    });
    const read = chatReadMap_(me);
    read[key] = now.getTime();
    PropertiesService.getScriptProperties().setProperty(chatReadKey_(me), JSON.stringify(read));
    chatBump_();
    return { success: true, id: id, ts: now.getTime() };
  } catch (err) { console.error("chatSend", err); return { success: false, message: err.message }; }
}

/** Removes a message for everyone: your own, or any message if you are an Admin. The row stays, marked deleted. */
function chatDelete(token, id) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    const me = str_(s.email).toLowerCase(), admin = str_(s.account).toLowerCase() === "admin";
    return withLock_(function () {
      const ss = getSpreadsheet_(), sh = ss.getSheetByName(CHAT_SHEET_NAME);
      const m = chatRows_(ss).filter(function (x) { return x.id === str_(id); })[0];
      if (!sh || !m || !chatAllowed_(m.chat, me)) return { success: false, message: "That message was not found." };
      if (m.from !== me && !(admin && m.chat === CHAT_ALL) && m.chat !== "AI:" + me) return { success: false, message: "You can only delete your own messages." };
      sh.getRange(m.row, 7).setValue("DELETED " + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm") + " BY " + me);
      chatBump_();
      return { success: true };
    });
  } catch (err) { console.error("chatDelete", err); return { success: false, message: err.message }; }
}


// ==========================================
// 19. ASK AI (an assistant inside the chat, answered by Google Gemini)   (v1.5.0)
// ==========================================
// The API key is NOT written in this file: an Admin pastes it once in API Access → Ask AI and it is kept in
// Script Properties. Each question is sent to Google together with a short summary of what the asking user
// is allowed to see in the dashboard, so answers can be about the yard. The assistant cannot change anything.
const AI_DEFAULT_MODEL = "gemini-3.1-flash-lite";   // the model this key is known to work with
const AI_SENDER = "ai@assistant";
const AI_MAX_PER_HOUR = 30;       // questions per user per hour
const AI_HISTORY = 10;            // earlier messages of the conversation sent along

function aiConfig_() {
  const p = PropertiesService.getScriptProperties();
  // Google only accepts model names in lowercase, without spaces ("gemini-3.1-flash-lite")
  const model = str_(p.getProperty("AI_MODEL")).toLowerCase().replace(/^models\//, "").replace(/\s+/g, "-");
  return { key: str_(p.getProperty("AI_KEY")).trim(), model: model || AI_DEFAULT_MODEL };
}
function aiReady_() { return !!PropertiesService.getScriptProperties().getProperty("AI_KEY"); }
function aiSettingsView_() {
  const c = aiConfig_();
  return { success: true, hasKey: !!c.key, keyHint: c.key ? "••••" + c.key.slice(-4) : "", model: c.model, defaultModel: AI_DEFAULT_MODEL, perHour: AI_MAX_PER_HOUR };
}
/** Admin → API Access → Ask AI. */
function getAiSettings(token) {
  requireSession_(token);
  try { return aiSettingsView_(); } catch (err) { return { success: false, message: err.message }; }
}
/** Admin: save the key (empty = keep the one on record; "REMOVE" = delete it) and the model name. */
function saveAiSettings(token, payload) {
  const s = requireSession_(token);
  try {
    payload = payload || {};
    const p = PropertiesService.getScriptProperties(), key = str_(payload.key).trim();
    const model = str_(payload.model).trim().toLowerCase().replace(/^models\//, "").replace(/\s+/g, "-") || AI_DEFAULT_MODEL;
    if (!/^[A-Za-z0-9._\-]{3,80}$/.test(model)) return { success: false, message: "The model name looks wrong (example: " + AI_DEFAULT_MODEL + ")." };
    if (key === "REMOVE") { p.deleteProperty("AI_KEY"); auditLog_(USER_LOG_SHEET_NAME, "ASK AI", "AI KEY REMOVED", "", "", s); }
    else if (key) {
      if (key.length < 20 || /\s/.test(key)) return { success: false, message: "That does not look like an API key." };
      p.setProperty("AI_KEY", key);
      auditLog_(USER_LOG_SHEET_NAME, "ASK AI", "AI KEY SAVED", "", "••••" + key.slice(-4), s);
    }
    p.setProperty("AI_MODEL", model);
    chatBump_();
    return Object.assign(aiSettingsView_(), { message: key === "REMOVE" ? "The key was removed. Ask AI is off." : "Saved." });
  } catch (err) { console.error("saveAiSettings", err); return { success: false, message: err.message }; }
}
/** Admin: one short question to check that the key and model work. */
function testAi(token) {
  requireSession_(token);
  try {
    if (!aiReady_()) return { success: false, message: "Paste the API key and save first." };
    const r = aiAsk_("Reply with exactly: AI is working.", [], "You are a connection test.");
    return r.ok ? { success: true, message: "Working. The AI answered: " + r.text.slice(0, 120) } : { success: false, message: r.error };
  } catch (err) { console.error("testAi", err); return { success: false, message: err.message }; }
}

/**
 * Admin: asks Google which models this key can use for answering questions, best guess first.
 * Returns { success, models: [names], suggested }.
 */
function listAiModels(token) {
  requireSession_(token);
  try {
    const c = aiConfig_();
    if (!c.key) return { success: false, message: "Paste the API key and save first." };
    let res;
    try { res = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": c.key }, muteHttpExceptions: true }); }
    catch (err) { return { success: false, message: /UrlFetchApp|external_request/i.test(err.message) ? "The system is not allowed to reach Google yet: run authorizeSystem once in the Apps Script editor." : "Could not reach Google: " + str_(err.message).slice(0, 160) }; }
    const code = res.getResponseCode(), txt = str_(res.getContentText());
    if (code >= 300) {
      let msg = "";
      try { msg = str_((JSON.parse(txt).error || {}).message); } catch (e) { msg = txt.slice(0, 200); }
      return { success: false, message: "Google would not list the models (" + code + "): " + msg.slice(0, 220) };
    }
    let list = [];
    try { list = JSON.parse(txt).models || []; } catch (e) { list = []; }
    const names = list.filter(function (m) { return (m.supportedGenerationMethods || []).indexOf("generateContent") !== -1; })
      .map(function (m) { return str_(m.name).replace(/^models\//, ""); })
      .filter(function (n) { return /^gemini/i.test(n) && !/embedding|tts|audio|image|vision|live|robotics|computer-use|aqa|learnlm/i.test(n); });
    if (!names.length) return { success: false, message: "Google returned no usable models for this key." };
    // newest generation first; within one, "flash" (fast and cheap) before "pro", plain names before previews / dated ones
    const ver = function (n) { const m = /gemini-(\d+(?:\.\d+)?)/.exec(n); return m ? Number(m[1]) : 0; };
    const rank = function (n) { return (/flash-lite/.test(n) ? 1 : /flash/.test(n) ? 0 : /pro/.test(n) ? 2 : 3) + (/preview|exp|latest|\d{3,}/.test(n) ? 10 : 0); };
    names.sort(function (a, b) { return (rank(a) >= 10) - (rank(b) >= 10) || ver(b) - ver(a) || rank(a) - rank(b) || (a < b ? -1 : 1); });
    return { success: true, models: names.slice(0, 40), suggested: names[0], current: c.model, hasCurrent: names.indexOf(c.model) !== -1 };
  } catch (err) { console.error("listAiModels", err); return { success: false, message: err.message }; }
}

/** One call to Gemini. history = [{ role: "user" | "model", text }]. Returns { ok, text } or { ok: false, error }. */
function aiAsk_(question, history, system) {
  const c = aiConfig_();
  if (!c.key) return { ok: false, error: "Ask AI is not set up yet. An Admin has to paste the API key in API Access." };
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: (history || []).map(function (h) { return { role: h.role, parts: [{ text: h.text }] }; }).concat([{ role: "user", parts: [{ text: question }] }]),
    generationConfig: { temperature: 0.3, maxOutputTokens: 1200 }
  };
  const opts = { method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true, headers: { "x-goog-api-key": c.key } };
  // the Gemini API first; keys made for Vertex AI are accepted by the second address
  const urls = ["https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(c.model) + ":generateContent",
                "https://aiplatform.googleapis.com/v1/publishers/google/models/" + encodeURIComponent(c.model) + ":generateContent"];
  let lastErr = "";
  const tried = [], names = ["Gemini API", "Vertex AI"];
  for (let i = 0; i < urls.length; i++) {
    let res;
    try { res = UrlFetchApp.fetch(urls[i], opts); }
    catch (err) {
      const fix = ocrProblem_(err.message);
      return { ok: false, error: /UrlFetchApp|external_request/i.test(err.message) ? "The system is not allowed to reach the AI yet. In the Apps Script editor run authorizeSystem once (appsscript.json needs the script.external_request line)." : (fix || "Could not reach the AI: " + str_(err.message).slice(0, 160)) };
    }
    const code = res.getResponseCode(), txt = str_(res.getContentText());
    if (code < 300) {
      let data = {};
      try { data = JSON.parse(txt); } catch (e) { data = {}; }
      const cand = (data.candidates || [])[0] || {};
      const out = ((cand.content || {}).parts || []).map(function (p) { return p && p.text !== undefined && p.text !== null ? String(p.text) : ""; }).join("").trim();
      if (out) return { ok: true, text: out.slice(0, 4000) };
      return { ok: false, error: "The AI gave no answer" + (cand.finishReason ? " (" + cand.finishReason + ")" : (data.promptFeedback || {}).blockReason ? " (blocked: " + data.promptFeedback.blockReason + ")" : "") + ". Try asking in another way." };
    }
    let msg = "";
    try { msg = str_((JSON.parse(txt).error || {}).message); } catch (e) { msg = txt.slice(0, 200); }
    const off = /has not been used in project|is disabled|SERVICE_DISABLED|Enable it by visiting/i.test(msg);
    const proj = (/project\s+(\d{6,})/i.exec(msg) || [])[1] || "";
    lastErr = code === 429 ? "The AI is busy or the key's usage limit was reached. Try again in a minute."
      : off ? "the service is switched off in the key's Google Cloud project" + (proj ? " (" + proj + ")" : "")
      : code === 404 ? "the model \"" + c.model + "\" was not found"
      : (code === 400 || code === 401 || code === 403) ? "refused (" + code + "): " + msg.slice(0, 140)
      : "error (" + code + "): " + msg.slice(0, 140);
    tried.push({ name: names[i], code: code, off: off, proj: proj, text: lastErr });
    if (code === 429) return { ok: false, error: lastErr };                       // the other address would be over the limit too
  }
  // say what each address answered, then the step that fixes it
  const allOff = tried.length && tried.every(function (t) { return t.off; }), anyOff = tried.filter(function (t) { return t.off; })[0];
  // the Gemini API's own reply decides: a model problem there is a model problem, whatever the second address says
  const first = tried[0] || {};
  const modelMissing = first.code === 404 || (first.code === 400 && /model/i.test(first.text)) || tried.some(function (t) { return t.code === 404; });
  let fix = "";
  if (allOff || (anyOff && !modelMissing && first.off)) fix = " FIX: easiest is to make a new key at aistudio.google.com/apikey (it switches the service on by itself) and paste it here. Or, in the Google Cloud console of project " + (anyOff.proj || "that owns the key") + ", open APIs & Services > Library and enable \"Generative Language API\", wait 2 minutes and press Test again.";
  else if (modelMissing) fix = " FIX: the model name \"" + c.model + "\" is not accepted for this key. In API Access > Ask AI press Find models and pick one from the list (or type " + AI_DEFAULT_MODEL + "), then Save and Test.";
  else if (first.code === 400 || first.code === 401 || first.code === 403) fix = " FIX: check the key in API Access > Ask AI: paste it again without spaces, Save and Test.";
  return { ok: false, error: "The AI could not answer. " + tried.map(function (t) { return t.name + ": " + t.text; }).join(" | ") + "." + fix };
}

/** A short text summary of what this user may see, for the AI to answer from. */
function aiContext_(s) {
  const role = str_(s.account).toLowerCase(), tz = Session.getScriptTimeZone(), now = Date.now();
  const lines = ["Date and time now: " + Utilities.formatDate(new Date(), tz, "EEEE, MMMM d, yyyy h:mm a") + " (Philippines).",
                 "The person asking: " + (str_(s.nickname) || s.email) + ", role " + s.account + "."];
  const add = function (title, rows) { lines.push("", title + (rows.length ? ":" : ": none."), rows.slice(0, 60).join("\n")); };
  let data = null;
  try { data = buildDashboardData_(); } catch (e) { console.error("aiContext_", e); }
  if (data) {
    const fleetRoles = ["admin", "tala", "maintenance", "operation", "dispatcher", "tala controller"];
    if (fleetRoles.indexOf(role) !== -1) {
      const act = ((data.fleet || {}).active || []);
      add("TRUCKS INSIDE THE YARD NOW (" + act.length + ")", act.map(function (t) {
        return "- " + t.plate + " | driver: " + (t.driver || t.assignedDriver || "none") + " | condition: " + (t.cargoStatus || "-") + " | maintenance: " + (t.maintenanceStatus || "-") + " | inside for " + (t.ts ? ago_(t.ts) : "?");
      }));
    }
    if (role === "admin" || role === "hr") {
      const ppl = ((data.manpower || {}).latestStatus || []);
      add("EMPLOYEES INSIDE THE GARAGE NOW (" + ppl.length + ")", ppl.map(function (p) { return "- " + (p.name || p.colA || "") + " | " + (p.position || "") + " | since " + (p.ts ? fmtWhen_(p.ts) : "?"); }));
      lines.push("", "Employees on the manpower list: " + ((data.manpowerList || []).length) + ".");
    }
    if (FUEL_ROLES.indexOf(role) !== -1) {
      const y = now - 7 * 864e5, fr = ((data.fuel || {}).rows || []).filter(function (r) { return r.ts >= y; });
      lines.push("", "FUEL, LAST 7 DAYS: " + fr.length + " refuels, " + Math.round(fr.reduce(function (a, r) { return a + (r.liters || 0); }, 0)) + " liters." +
        (((data.fuel || {}).tank || {}).enabled ? " Fuel tank balance: " + Math.round(data.fuel.tank.balance || 0) + " L." : ""));
      const per = {};
      fr.forEach(function (r) { const k = r.plate || "?"; const o = per[k] || (per[k] = { liters: 0, n: 0, km: 0 }); o.liters += r.liters || 0; o.n++; o.km += r.distance || 0; });
      add("FUEL PER TRUCK, LAST 7 DAYS (liters = fuel put in)", Object.keys(per).sort(function (x, y) { return per[y].liters - per[x].liters; }).map(function (k) {
        return "- " + k + " | " + Math.round(per[k].liters) + " L in " + per[k].n + " refuel" + (per[k].n === 1 ? "" : "s") + (per[k].km ? " | " + Math.round(per[k].km) + " km between refuels" : "");
      }));
      add("UNUSUAL REFUELS, LAST 30 DAYS", ((data.fuel || {}).anomalies || []).map(function (a) { return "- " + a.plate + " | " + fmtWhen_(a.ts) + " | " + a.text; }));
    }
    if (MAINT_ROLES.indexOf(role) !== -1) {
      try { add("SCHEDULED MAINTENANCE DUE OR OVERDUE", readPmSchedule_(getSpreadsheet_(), data.fuel, alertSettings_()).filter(function (t) { return t.state === "OVERDUE" || t.state === "DUE SOON"; }).map(function (t) { return "- " + t.plate + " | " + t.task + " | " + t.state + " | " + t.dueText; })); } catch (e) { console.error("ai pm", e); }
      try { add("TRUCKS UNDER REPAIR", openRepairs_(getSpreadsheet_()).map(function (r) { return "- " + r.plate + " | " + r.status + " | for " + ago_(r.start); })); } catch (e) { console.error("ai repairs", e); }
    }
    if (DOC_ROLES.indexOf(role) !== -1) {
      try {
        const st = alertSettings_();
        add("DOCUMENTS EXPIRED OR EXPIRING WITHIN " + st.docDays + " DAYS", readDocuments_(getSpreadsheet_()).filter(function (d) { return d.days !== null && d.days <= st.docDays; }).map(function (d) { return "- " + d.owner + " | " + d.doc + " | expires " + d.expiryText + " (" + docDaysText_(d.days) + ")"; }));
      } catch (e) { console.error("ai docs", e); }
    }
    if (TALA_VIEW_ROLES.indexOf(role) !== -1 && data.talaContainers && data.talaContainers.storage) {
      const S = data.talaContainers.storage;
      lines.push("", "TALA CONTAINERS STORED BY 2C: " + S.total + " of " + S.limit + " (balance " + S.balance + "; 20-footers " + S.c20 + ", 40-footers " + S.c40 + ").");
    }
  }
  return lines.join("\n").slice(0, 24000);
}

/** A message to "Ask AI": saves the question, asks Gemini, saves the answer. */
function aiChat_(s, key, text) {
  const me = str_(s.email).toLowerCase(), cache = CacheService.getScriptCache();
  if (!aiReady_()) return { success: false, message: "Ask AI is not set up yet. An Admin has to paste the API key in API Access → Ask AI." };
  const slot = "ai_rate_" + me + "_" + Math.floor(Date.now() / 3600e3), used = Number(cache.get(slot) || 0) + 1;
  if (used > AI_MAX_PER_HOUR) return { success: false, message: "You reached the limit of " + AI_MAX_PER_HOUR + " questions per hour. Try again later." };
  cache.put(slot, String(used), 3700);
  const ss = getSpreadsheet_(), id = Utilities.getUuid().slice(0, 12), now = new Date();
  const history = chatRows_(ss).filter(function (m) { return m.chat === key && !m.deleted; }).slice(-AI_HISTORY)
    .map(function (m) { return { role: m.from === AI_SENDER ? "model" : "user", text: m.text }; });
  const safe = function (t) { return /^[=+\-@]/.test(t) ? "'" + t : t; };
  withLock_(function () { logSheet_(ss, CHAT_SHEET_NAME, CHAT_HEADERS).appendRow([id, now, key, me, str_(s.nickname) || me.split("@")[0], safe(text), ""]); });
  const system = "You are the assistant inside the 2C Trucking Operations Dashboard, a system for a trucking company's yard in the Philippines. " +
    "Answer briefly and plainly, in the language the person writes in (English, Filipino or Taglish). " +
    "For facts about trucks, people, fuel, documents or maintenance, use ONLY the DASHBOARD DATA below; if it is not there, say you can't see it and say which screen of the dashboard has it. " +
    "Never invent plate numbers, names, dates or figures. You cannot change anything in the system; explain which screen to use instead. " +
    "The data shows only what this person's role is allowed to see; do not guess at anything else. Plain text only, no markdown symbols.\n\nDASHBOARD DATA\n" + aiContext_(s);
  const r = aiAsk_(text, history, system);
  const reply = r.ok ? r.text : "Sorry, I could not answer: " + r.error;
  const at = new Date(Math.max(Date.now(), now.getTime() + 1));
  withLock_(function () { logSheet_(ss, CHAT_SHEET_NAME, CHAT_HEADERS).appendRow([Utilities.getUuid().slice(0, 12), at, key, AI_SENDER, "AI", safe(reply), ""]); });
  const read = chatReadMap_(me);
  read[key] = at.getTime();
  PropertiesService.getScriptProperties().setProperty(chatReadKey_(me), JSON.stringify(read));
  chatBump_();
  return { success: true, id: id, ts: now.getTime(), ai: true, answered: r.ok };
}


// ==========================================
// 20. VISITOR REGISTRATION (scheduled visits with a QR pass)
// ==========================================
// Any dashboard user schedules a visitor (dates, expected time, purpose). Each visitor gets a pass with a
// QR code; the guard scans it with a phone camera and sees whether the pass is valid today.
// Sheet VISITOR PASSES (made automatically), one row per visitor per scheduled visit.
const VISIT_SHEET_NAME = "VISITOR PASSES";
const VISIT_HEADERS = ["CODE", "CREATED", "HOST EMAIL", "HOST NAME", "VISITOR", "GENDER", "VISITOR TYPE", "COMPANY", "CONTACT",
                       "VEHICLE PLATE", "START DATE", "END DATE", "EXPECTED TIME", "PURPOSE", "STATUS", "SCANS", "LAST SCAN"];
const VISIT_PURPOSES = ["Delivery", "Pick up", "Client / Customer meeting", "Supplier / Vendor", "Job applicant / Interview",
                        "Contractor / Repair work", "Government / Inspection", "Personal visit", "Others"];
const VISIT_TYPES = ["General Guest", "Client", "Supplier", "Contractor", "Applicant", "Government", "Family / Friend"];
const VISIT_GENDERS = ["Male", "Female", "Prefer not to say"];
const VISIT_ALL_ROLES = ["admin", "hr"];   // see and cancel everyone's visits
const VISIT_MAX_DAYS = 31;

function visitIso_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
  const t = str_(v); return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : "";
}
function visitTime_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, "HH:mm");
  const t = str_(v); return /^\d{2}:\d{2}$/.test(t) ? t : "";
}
function visitState_(v, today) {
  if (/cancel/i.test(v.status)) return "CANCELLED";
  if (today < v.start) return "UPCOMING";
  if (today > v.end) return "PAST";
  return "TODAY";
}
/** Every pass, oldest first. `sheet` may be null when nothing was scheduled yet. */
function readVisits_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, VISIT_HEADERS.length).getValues();
  const out = [];
  rows.forEach(function (r, i) {
    if (!str_(r[0])) return;
    const v = { row: i + 2, code: str_(r[0]), created: r[1] instanceof Date ? r[1].getTime() : 0, hostEmail: str_(r[2]).toLowerCase(), host: str_(r[3]),
                name: str_(r[4]), gender: str_(r[5]), type: str_(r[6]), company: str_(r[7]), contact: str_(r[8]), plate: str_(r[9]),
                start: visitIso_(r[10], tz), end: visitIso_(r[11], tz), time: visitTime_(r[12], tz), purpose: str_(r[13]),
                status: str_(r[14]) || "Scheduled", scans: Number(r[15]) || 0, lastScan: r[16] instanceof Date ? r[16].getTime() : 0 };
    v.state = visitState_(v, today);
    out.push(v);
  });
  return out;
}
function visitLinkBase_() {
  try { return (ScriptApp.getService().getUrl() || "") + "?visit="; } catch (e) { return ""; }
}

/** The visits this user may see (their own; Admin and HR: everyone's), newest first. */
function getVisits(token) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    const all = VISIT_ALL_ROLES.indexOf(str_(s.account).toLowerCase()) !== -1, me = str_(s.email).toLowerCase();
    const list = readVisits_(getSpreadsheet_().getSheetByName(VISIT_SHEET_NAME))
      .filter(function (v) { return all || v.hostEmail === me; }).reverse().slice(0, 400)
      .map(function (v) { delete v.row; return v; });
    return { success: true, visits: list, seeAll: all, link: visitLinkBase_(), purposes: VISIT_PURPOSES, types: VISIT_TYPES, genders: VISIT_GENDERS };
  } catch (err) {
    console.error("getVisits", err);
    return { success: false, message: err.message };
  }
}

/** Schedules a visit for 1 to 10 visitors; each gets a pass. */
function scheduleVisit(token, payload) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    payload = payload || {};
    const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    const start = visitIso_(payload.start, tz), end = visitIso_(payload.end, tz), time = visitTime_(payload.time, tz);
    if (!start || !end) return { success: false, message: "Pick the start and end date of the visit." };
    if (start < today) return { success: false, message: "The start date has already passed." };
    if (end < start) return { success: false, message: "The end date is before the start date." };
    if ((parseIsoDate_(end) - parseIsoDate_(start)) / 864e5 > VISIT_MAX_DAYS) return { success: false, message: "A visit can cover up to " + VISIT_MAX_DAYS + " days." };
    if (!time) return { success: false, message: "Pick the expected time." };
    const purpose = str_(payload.purpose).replace(/\s+/g, " ").slice(0, 80);   // typed by the user
    if (purpose.length < 2) return { success: false, message: "Type the purpose of the visit." };
    const contact = str_(payload.contact).slice(0, 30), plate = str_(payload.plate).toUpperCase().slice(0, 15);
    const people = (Array.isArray(payload.visitors) ? payload.visitors : []).slice(0, 10).map(function (v) {
      v = v || {};
      return { name: str_(v.name).replace(/\s+/g, " ").slice(0, 60),
               gender: VISIT_GENDERS.filter(function (x) { return x === str_(v.gender); })[0] || "",
               type: VISIT_TYPES.filter(function (x) { return x === str_(v.type); })[0] || VISIT_TYPES[0],
               company: str_(v.company).slice(0, 60) };
    });
    if (!people.length) return { success: false, message: "Add at least one visitor." };
    if (people.some(function (v) { return v.name.length < 2; })) return { success: false, message: "Every visitor needs a name." };
    const hostName = str_(s.nickname) || str_(s.email);
    const made = withLock_(function () {
      const sheet = logSheet_(getSpreadsheet_(), VISIT_SHEET_NAME, VISIT_HEADERS);
      const now = new Date(), first = sheet.getLastRow() + 1;
      const rows = people.map(function (v) {
        const code = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").slice(0, 24);
        return [code, now, str_(s.email).toLowerCase(), hostName, v.name, v.gender, v.type, v.company, contact, plate, start, end, time, purpose, "Scheduled", 0, ""];
      });
      const range = sheet.getRange(first, 1, rows.length, VISIT_HEADERS.length);
      sheet.getRange(first, 9, rows.length, 5).setNumberFormat("@");   // contact, plate, dates and time stay as typed
      range.setValues(rows);
      SpreadsheetApp.flush();
      return rows.map(function (r) { return r[0]; });
    });
    return { success: true, codes: made, message: "Successfully scheduled visitor appointment." };
  } catch (err) {
    console.error("scheduleVisit", err);
    return { success: false, message: err.message };
  }
}

/** Cancels a scheduled visit (the person who scheduled it, Admin or HR). The QR code then shows CANCELLED. */
function cancelVisit(token, code) {
  const s = requireSession_(token, DASHBOARD_ROLES);
  try {
    code = str_(code);
    const all = VISIT_ALL_ROLES.indexOf(str_(s.account).toLowerCase()) !== -1, me = str_(s.email).toLowerCase();
    return withLock_(function () {
      const sheet = getSpreadsheet_().getSheetByName(VISIT_SHEET_NAME);
      const v = readVisits_(sheet).filter(function (x) { return x.code === code; })[0];
      if (!v) return { success: false, message: "That visit was not found. Please reload." };
      if (!all && v.hostEmail !== me) return { success: false, message: "Only the person who scheduled this visit can cancel it." };
      sheet.getRange(v.row, 15).setValue("Cancelled by " + (str_(s.nickname) || s.email));
      SpreadsheetApp.flush();
      return { success: true, message: "Visit of " + v.name + " cancelled." };
    });
  } catch (err) {
    console.error("cancelVisit", err);
    return { success: false, message: err.message };
  }
}

function htmlEsc_(v) {
  return str_(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function visitDateText_(iso) {
  const d = parseIsoDate_(iso);
  return d ? Utilities.formatDate(d, Session.getScriptTimeZone(), "MMM d, yyyy") : "-";
}
function visitTimeText_(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(str_(t)); if (!m) return "-";
  const h = Number(m[1]);
  return (h % 12 || 12) + ":" + m[2] + (h < 12 ? " AM" : " PM");
}

/** The page a guard sees after scanning a pass: is it valid today, who is it, who are they visiting. */
function visitPage_(code) {
  let v = null, problem = "";
  try {
    code = str_(code).replace(/[^A-Za-z0-9]/g, "").slice(0, 40);
    const sheet = getSpreadsheet_().getSheetByName(VISIT_SHEET_NAME);
    v = code ? readVisits_(sheet).filter(function (x) { return x.code === code; })[0] || null : null;
    if (v) {
      try { sheet.getRange(v.row, 16, 1, 2).setValues([[v.scans + 1, new Date()]]); } catch (e) { console.error("visit scan count", e); }
    }
  } catch (err) { console.error("visitPage_", err); problem = "The pass could not be checked right now. Please try again."; }

  const look = { TODAY: ["#15803d", "VALID TODAY", "This visitor is expected today."],
                 UPCOMING: ["#b45309", "NOT YET VALID", "This pass starts on a later date."],
                 PAST: ["#b91c1c", "EXPIRED", "The dates of this pass have passed."],
                 CANCELLED: ["#b91c1c", "CANCELLED", "This visit was cancelled."] };
  const s = v ? look[v.state] : ["#b91c1c", problem ? "TRY AGAIN" : "PASS NOT FOUND", problem || "This QR code is not a 2C Trucking visitor pass."];
  const row = function (k, val) {
    return '<tr><td style="padding:7px 0;color:#6b7280;font-size:13px;width:38%;vertical-align:top">' + k + '</td><td style="padding:7px 0;font-weight:700;font-size:15px">' + htmlEsc_(val || "-") + "</td></tr>";
  };
  const dates = v ? (v.start === v.end ? visitDateText_(v.start) : visitDateText_(v.start) + " to " + visitDateText_(v.end)) : "";
  const body = '<div style="max-width:460px;margin:0 auto;font-family:Arial,Helvetica,sans-serif;color:#15181E">' +
    '<div style="background:#15181E;color:#fff;padding:14px 18px;border-bottom:4px solid #D92B26;font-weight:800;letter-spacing:1px">2C TRUCKING &middot; VISITOR PASS</div>' +
    '<div style="background:' + s[0] + ';color:#fff;padding:22px 18px;text-align:center"><div style="font-size:30px;font-weight:800;letter-spacing:1px">' + s[1] + '</div><div style="font-size:14px;margin-top:6px">' + htmlEsc_(s[2]) + "</div></div>" +
    (v ? '<div style="padding:16px 18px;background:#fff"><div style="font-size:24px;font-weight:800;text-transform:uppercase">' + htmlEsc_(v.name) + '</div>' +
         '<div style="color:#6b7280;font-size:13px;margin-bottom:8px">' + htmlEsc_([v.type, v.company].filter(Boolean).join(" · ")) + "</div>" +
         '<table style="width:100%;border-collapse:collapse">' + row("Visiting", v.host) + row("Purpose", v.purpose) + row("Date", dates) + row("Expected time", visitTimeText_(v.time)) +
         (v.plate ? row("Vehicle", v.plate) : "") + row("Checked", (v.scans + 1) + " time" + (v.scans ? "s" : "")) + "</table>" +
         '<p style="font-size:12px;color:#6b7280;margin:14px 0 0">Guard: check the visitor\'s valid ID against the name above, then log the visitor in the Security app as usual.</p></div>' : "") +
    '<div style="padding:10px 18px;font-size:11px;color:#9ca3af">Checked ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMM d, yyyy h:mm a") + "</div></div>";
  return HtmlService.createHtmlOutput('<body style="margin:0;background:#f3f4f6">' + body + "</body>")
    .setTitle("2C Trucking Visitor Pass")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}


// ==========================================
// 21. INSTALL UPDATE FROM GITHUB (Admin)
// ==========================================
// The newest Code.gs and Index.html are kept in the 2CYARD repository, folder apps-script. An Admin
// presses "Install update" (version window): the script downloads the two files, checks them, replaces
// its own files through the Apps Script API, makes a new version and points the web app at it.
// The live web app keeps running the old version until the very last step, so a failed install changes nothing live.
// Needs (once): Apps Script API turned on, and in appsscript.json the scopes
//   https://www.googleapis.com/auth/script.projects  and  https://www.googleapis.com/auth/script.deployments
const UPDATE_SOURCE = "https://raw.githubusercontent.com/ManuObuenIII/2CYARD/main/apps-script/";
const SCRIPT_API = "https://script.googleapis.com/v1/projects/";

function versionOf_(text, quote) {
  const m = new RegExp("const APP_VERSION = " + quote + "(\\d+\\.\\d+\\.\\d+)" + quote + ";").exec(text || "");
  return m ? m[1] : "";
}
function versionNewer_(a, b) {   // is a newer than b
  const x = str_(a).split(".").map(Number), y = str_(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
function updateFile_(name) {
  const r = UrlFetchApp.fetch(UPDATE_SOURCE + name + "?t=" + Date.now(), { muteHttpExceptions: true, headers: { "Cache-Control": "no-cache" } });
  if (r.getResponseCode() !== 200) throw new Error("GitHub did not send " + name + " (" + r.getResponseCode() + ").");
  return r.getContentText("UTF-8");
}
/** A plain reason and the fix for a refused Apps Script API call. */
function updateProblem_(code, text) {
  const t = str_(text);
  if (/User has not enabled the Apps Script API/i.test(t))
    return "Turn on the Apps Script API first: open script.google.com/home/usersettings, switch Google Apps Script API to ON, wait a minute and try again.";
  if (/has not been used in project|SERVICE_DISABLED|accessNotConfigured|it is disabled/i.test(t))
    return "The Apps Script API is not enabled for this script's Google Cloud project. The script must be linked to a Google Cloud project of yours with the Apps Script API enabled (Project Settings > Google Cloud Platform (GCP) Project). Ask Claude for the steps.";
  if (code === 403 && /scope|PERMISSION_DENIED|insufficient/i.test(t))
    return "Permission is missing. In appsscript.json add the scopes https://www.googleapis.com/auth/script.projects and https://www.googleapis.com/auth/script.deployments, save, run authorizeSystem once in the editor, deploy, and try again.";
  return "Google refused the request (" + code + "): " + t.replace(/\s+/g, " ").slice(0, 220);
}
function scriptApi_(method, path, body) {
  const opt = { method: method, muteHttpExceptions: true, headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } };
  if (body) { opt.contentType = "application/json"; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch(SCRIPT_API + ScriptApp.getScriptId() + path, opt);
  if (r.getResponseCode() >= 300) throw new Error(updateProblem_(r.getResponseCode(), r.getContentText()));
  return JSON.parse(r.getContentText() || "{}");
}

/** Admin: which version is on GitHub. */
function checkForUpdate(token) {
  requireSession_(token, ADMIN_ROLES);
  try {
    const available = versionOf_(updateFile_("Code.gs"), '"');
    if (!available) return { success: false, message: "The Code.gs on GitHub has no version number." };
    return { success: true, current: APP_VERSION, available: available, newer: versionNewer_(available, APP_VERSION) };
  } catch (err) {
    console.error("checkForUpdate", err);
    return { success: false, message: err.message };
  }
}

/** Admin: download the files from GitHub, replace this project's Code and Index, make a version and deploy it. */
function installUpdate(token) {
  const s = requireSession_(token, ADMIN_ROLES);
  try {
    const code = updateFile_("Code.gs"), page = updateFile_("Index.html");
    const v = versionOf_(code, '"'), pv = versionOf_(page, "'");
    if (!v || v !== pv) return { success: false, message: "The files on GitHub do not match (Code.gs is " + (v || "?") + ", Index.html is " + (pv || "?") + "). Nothing was changed." };
    if (!versionNewer_(v, APP_VERSION)) return { success: false, message: "GitHub has version " + v + ", which is not newer than this one (" + APP_VERSION + "). Nothing was changed." };
    if (code.length < 100000 || page.length < 300000 || page.indexOf("</html>") === -1 || code.indexOf("function doGet(") === -1)
      return { success: false, message: "The files on GitHub look incomplete. Nothing was changed." };
    try { new Function(code); } catch (e) { return { success: false, message: "The Code.gs on GitHub has an error (" + e.message + "). Nothing was changed." }; }

    return withLock_(function () {
      const content = scriptApi_("get", "/content");
      const files = (content.files || []).map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
      const codeFile = files.filter(function (f) { return f.type === "SERVER_JS" && f.name === "Code"; })[0];
      const pageFile = files.filter(function (f) { return f.type === "HTML" && f.name === "Index"; })[0];
      if (!codeFile || !pageFile) return { success: false, message: "This project must have the files Code.gs and Index.html (found: " + files.map(function (f) { return f.name; }).join(", ") + "). Nothing was changed." };
      codeFile.source = code; pageFile.source = page;
      scriptApi_("put", "/content", { files: files });
      const made = scriptApi_("post", "/versions", { description: "v" + v + " installed from GitHub by " + s.email });
      const m = /\/s\/([^\/]+)\/exec/.exec(ScriptApp.getService().getUrl() || "");
      if (!m) return { success: true, partial: true, message: "The files are updated and version " + made.versionNumber + " was made, but the web app link was not found. Finish in Deploy > Manage deployments > Edit > choose the new version > Deploy." };
      scriptApi_("put", "/deployments/" + m[1], { deploymentConfig: { scriptId: ScriptApp.getScriptId(), versionNumber: made.versionNumber, manifestFileName: "appsscript", description: "v" + v } });
      return { success: true, version: v, message: "Version " + v + " is installed and live. Reload the dashboard." };
    });
  } catch (err) {
    console.error("installUpdate", err);
    return { success: false, message: err.message };
  }
}
