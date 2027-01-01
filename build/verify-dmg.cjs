// electron-builder hook: fails the build if the app inside a DMG isn't validly signed.
// macOS reports such an app as "damaged". Checks the DMG itself, since that is what ships.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

module.exports = async function verify({ artifactPaths }) {
  for (const dmg of artifactPaths.filter((p) => p.endsWith('.dmg'))) {
    const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-dmg-'))
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-quiet', '-mountpoint', mount, dmg])
    try {
      const app = fs.readdirSync(mount).find((name) => name.endsWith('.app'))
      if (!app) throw new Error(`No app inside ${dmg}`)
      execFileSync('codesign', ['--verify', '--deep', '--strict', path.join(mount, app)], { stdio: 'inherit' })
      console.log(`[verify-dmg] ${path.basename(dmg)}: signature ok`)
    } finally {
      execFileSync('hdiutil', ['detach', '-quiet', mount])
      fs.rmdirSync(mount)
    }
  }
  return []
}
