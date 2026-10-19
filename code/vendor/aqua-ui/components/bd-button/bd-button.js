// Source: https://github.com/getaskclaw/aqua-weapp-ui (Apache-2.0).
// Local changes: circle shape and plain surface for map actions.
'use strict'

Component({
  properties: {
    variant: { type: String, value: 'primary' }, // primary | ghost | danger | plain
    size: { type: String, value: 'lg' }, // lg | md
    shape: { type: String, value: 'soft' }, // soft | pill | circle
    block: { type: Boolean, value: true },
    ariaLabel: { type: String, value: '' },
    loading: { type: Boolean, value: false },
    disabled: { type: Boolean, value: false }
  },

  methods: {
    onTap(event) {
      if (this.data.disabled || this.data.loading) return
      this.triggerEvent('tap', event.detail)
    }
  }
})
