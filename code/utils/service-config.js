// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
const BUILD_TARGET = 'v2'
const V1_URL = 'https://spell.haarry.top'
const V2_URL = 'https://direct-v2.haarry.top:28443'
const PROFILES = Object.freeze({ v1: V1_URL, v2: V2_URL })

function resolveService(platform, target = BUILD_TARGET) {
  if (!Object.prototype.hasOwnProperty.call(PROFILES, target)) throw new Error('未知服务版本')
  const base = PROFILES[target]
  const account = typeof platform.getAccountInfoSync === 'function' ? platform.getAccountInfoSync() : null
  if (!account || account.miniProgram.envVersion !== 'develop') return base
  const value = platform.getStorageSync('game.integrationServiceUrl')
  const local = typeof value === 'string' && value.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/)
  return (local && Number(local[1]) > 0 && Number(local[1]) <= 65535) || value === V2_URL ? value : base
}

module.exports = { BUILD_TARGET, V1_URL, V2_URL, PROFILES, resolveService }
