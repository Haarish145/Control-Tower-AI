const { DatabaseSync } = require('node:sqlite')

const db = new DatabaseSync('db.sqlite', { readOnly: true })
const tables = db.prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) LIKE '%policy%' ORDER BY name"
).all()

for (const table of tables) {
  try {
    const count = db.prepare(`SELECT COUNT(*) AS count FROM ${table.name}`).get().count
    const rows = db.prepare(`SELECT * FROM ${table.name} LIMIT 3`).all()
    console.log(`${table.name}=${count}`)
    console.log(JSON.stringify(rows))
  } catch (error) {
    console.log(`${table.name}=ERROR:${error.message}`)
  }
}

db.close()
