/** Every browser on iPhones and iPads runs on WebKit, whatever its name. iPads pretend to be Macs. */
export const isIOS = (): boolean => /iP(hone|ad|od)/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
