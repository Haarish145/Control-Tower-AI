const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("db.sqlite", { readOnly: true });
console.log("ExecutionAuthorizations:", db.prepare("SELECT COUNT(*) AS count FROM controltower_db_ExecutionAuthorizations").get().count);
console.log("ReceiptConsumptions:", db.prepare("SELECT COUNT(*) AS count FROM controltower_db_ReceiptConsumptions").get().count);
console.log("Integrity:", db.prepare("PRAGMA integrity_check").get().integrity_check);
db.close();
