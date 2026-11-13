// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-12

const CHECKIN_RADIUS_METERS = 10
const EARTH_RADIUS_METERS = 6371008.8

/** 经纬度必须为有限数值且位于合法范围；调用方需要保证两点使用同一种坐标系。 */
function isCoordinate(point) {
  return !!point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180
}

/**
 * Haversine 球面距离，输入两组 GCJ-02 经纬度，返回米。
 * 保留浮点精度供排序与边界判定，展示时再取整；clamp 处理浮点误差。
 */
function distanceMeters(from, to) {
  if (!isCoordinate(from) || !isCoordinate(to)) throw new TypeError('无效的经纬度')
  const radians = degrees => degrees * Math.PI / 180
  const latitudeDelta = radians(to.latitude - from.latitude)
  const longitudeDelta = radians(to.longitude - from.longitude)
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude))
    * Math.sin(longitudeDelta / 2) ** 2
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))))
}

/**
 * 返回带 distance / distanceText 的新对象，避免把页面显示字段写回原始任务。
 * 已定位时按实际距离排序，同距优先最近发布；未定位时保留接口顺序。
 * 待打卡优先与已结束时间排序由任务列表页在此结果上继续处理。
 */
function sortTasksByDistance(tasks, position) {
  const located = isCoordinate(position)
  const result = tasks.map(task => {
    const distance = located ? distanceMeters(position, task) : null
    const distanceText = distance === null ? '' : distance < 1000
      ? Math.round(distance) + ' 米' : (distance / 1000).toFixed(2) + ' 公里'
    return { ...task, distance, distanceText }
  })
  if (located) result.sort((a, b) => a.distance - b.distance || Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
  return result
}

/** iOS 等环境优先取 horizontalAccuracy，其他环境可用 accuracy；缺少有效精度返回 null。 */
function locationAccuracy(position) {
  const accuracy = [position.horizontalAccuracy, position.accuracy]
    .find(value => Number.isFinite(value) && value > 0)
  return accuracy === undefined ? null : accuracy
}

/**
 * 位置门槛：距离 ≤ 正数水平定位精度 + 任务半径，基础验证使用默认 10 米。
 * 缺少有效精度返回 uncertain，调用方不能把未知精度当作已经到达。
 * 该门槛是开发版宽松位置估计，未实现设备定位防伪。
 */
function assessLocation(position, target) {
  const distance = distanceMeters(position, target)
  const accuracy = locationAccuracy(position)
  const radius = target.radius === undefined ? CHECKIN_RADIUS_METERS : target.radius
  const allowedDistance = accuracy === null ? null : radius + accuracy
  const withinRadius = allowedDistance !== null && distance <= allowedDistance
  return {
    distance,
    accuracy,
    allowedDistance,
    withinRadius,
    status: accuracy === null ? 'uncertain' : (withinRadius ? 'inside' : 'outside')
  }
}

module.exports = { CHECKIN_RADIUS_METERS, isCoordinate, distanceMeters, sortTasksByDistance, locationAccuracy, assessLocation }
