// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-12

const CHECKIN_RADIUS_METERS = 10
const EARTH_RADIUS_METERS = 6371008.8

function isCoordinate(point) {
  return !!point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180
}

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

function sortTasksByDistance(tasks, position) {
  const located = isCoordinate(position)
  const result = tasks.map(task => {
    const distance = located ? distanceMeters(position, task) : null
    return { ...task, distance, distanceText: distance === null ? '' : Math.round(distance) + ' 米' }
  })
  if (located) result.sort((a, b) => a.distance - b.distance || b.id - a.id)
  return result
}

function assessLocation(position, target) {
  const distance = distanceMeters(position, target)
  const reportedAccuracy = [position.horizontalAccuracy, position.accuracy]
    .find(value => Number.isFinite(value) && value > 0)
  const accuracy = reportedAccuracy === undefined ? null : reportedAccuracy
  const allowedDistance = accuracy === null ? null : CHECKIN_RADIUS_METERS + accuracy
  const withinRadius = allowedDistance !== null && distance <= allowedDistance
  return {
    distance,
    accuracy,
    allowedDistance,
    withinRadius,
    status: accuracy === null ? 'uncertain' : (withinRadius ? 'inside' : 'outside')
  }
}

module.exports = { CHECKIN_RADIUS_METERS, isCoordinate, distanceMeters, sortTasksByDistance, assessLocation }
