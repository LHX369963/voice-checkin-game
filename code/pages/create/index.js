// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const { isCoordinate } = require('../../utils/location')
Page({
  data: { place: null, markers: [], spell: '', choosing: false, publishing: false, error: '' },
  onLoad() { this._visible = true; this._destroyed = false },
  onShow() { this._visible = true },
  onHide() { this._visible = false },
  onUnload() { this._visible = false; this._destroyed = true },
  onSpellInput(event) { this.setData({ spell: event.detail.value }) },
  async choosePlace() {
    if (this.data.choosing || this.data.publishing) return
    this.setData({ choosing: true, error: '' })
    try {
      const place = await api.chooseLocation()
      if (this._destroyed) return
      if (!isCoordinate(place)) throw new Error('选点坐标无效，请重新选择')
      this.setData({ place: { latitude: place.latitude, longitude: place.longitude,
        name: place.name || '选定地点', address: place.address || '' },
        markers: [{ id: 1, latitude: place.latitude, longitude: place.longitude, width: 30, height: 45 }] })
    } catch (error) {
      if (!this._destroyed && error.errMsg !== 'chooseLocation:fail cancel') this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ choosing: false })
    }
  },
  async publish() {
    if (this.data.publishing || this.data.choosing) return
    const place = this.data.place
    const spell = this.data.spell.trim()
    if (!place || !spell) { this.setData({ error: '请选择地点并填写咒语' }); return }
    this.setData({ publishing: true, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed || !this._visible) return
      const task = await api.request('/tasks', { method: 'POST',
        data: { place_name: place.name, address: place.address,
          latitude: place.latitude, longitude: place.longitude, spell } })
      if (!this._destroyed && this._visible) wx.redirectTo({ url: '/pages/task/index?id=' + task.id })
    } catch (error) {
      if (!this._destroyed && this._visible) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ publishing: false })
    }
  }
})
