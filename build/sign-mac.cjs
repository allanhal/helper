// electron-builder signing hook.
//
// macOS ties microphone and system-audio permissions to the app's signature. Ad-hoc
// signatures change on every build, so permissions would be lost after each update.
// When no Apple identity is found, use the self-signed certificate if this Mac has it.
const { execFileSync } = require('node:child_process')

const LOCAL_CERT = 'Meeting Helper Local Signing'

function hasLocalCert() {
  try {
    return execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }).includes(`"${LOCAL_CERT}"`)
  } catch {
    return false
  }
}

module.exports = async function sign(options) {
  const builderLib = require.resolve('app-builder-lib', { paths: [require.resolve('electron-builder')] })
  // Not `sign`: that one returns before finishing, so the DMG could get an unsigned app
  const { signApp } = require(require.resolve('@electron/osx-sign', { paths: [builderLib] }))
  const identity = options.identity || (hasLocalCert() ? LOCAL_CERT : '-')
  console.log(`[sign-mac] signing with ${identity === '-' ? 'an ad-hoc signature' : identity}`)
  await signApp({ ...options, identity, identityValidation: false })
}
