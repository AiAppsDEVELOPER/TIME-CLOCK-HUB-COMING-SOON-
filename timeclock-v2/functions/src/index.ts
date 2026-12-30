/**
 * Time Clock v2 — Cloud Functions entry point.
 * Every write the apps make goes through one of these.
 */

// Sign-in
export { pinLogin } from "./auth/pinLogin";
export { refreshSession } from "./auth/refreshSession";
export { setUserPin } from "./auth/setUserPin";

// Clock
export { clockIn } from "./clock/clockIn";
export { clockOut } from "./clock/clockOut";
export { startBreak, endBreak } from "./clock/breaks";

// Timesheets & pay weeks
export {
  getTimesheet, editEntry, voidEntry, requestFix, decideFix,
  lockPayPeriod, unlockPayPeriod, exportADP,
} from "./pay/timesheets";

// Schedules
export {
  saveTemplate, generateWeeks, upsertShift, cancelShift,
  claimOpenShift, decideClaim, requestSwap, respondSwap, decideSwap,
} from "./schedule/schedule";

// Time off
export { requestTimeOff, decideTimeOff, setPtoBalance } from "./timeoff/timeOff";

// Admin
export { upsertUser, setUserStatus, assignOfficer, removeOfficer } from "./admin/people";
export { upsertAccount, upsertPost, upsertHoliday, deleteHoliday, updateCompanySettings } from "./admin/places";
export { logInspection, registerPushToken, markAlertRead, upsertOpening, upsertOnboarding, listCoworkers } from "./admin/misc";

// Timed jobs
export { autoClockOut, lateNoShowCheck, payPeriodRollover, photoCleanup, nightlyBackup } from "./jobs/jobs";
