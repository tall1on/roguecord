import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
import './theme.css'
import App from './App.vue'
import router from './router'
import { installTwemojiDirective } from './directives/twemoji'
import { applyAppearance } from './utils/appearance'
import { startEmojiPrewarm } from './utils/emojiPrewarm'
import { installLongPressMenu, needsLongPressMenu } from './utils/longPressMenu'

applyAppearance()
const app = createApp(App)

app.use(createPinia())
app.use(router)
installTwemojiDirective(app)
app.mount('#app')
if (needsLongPressMenu()) installLongPressMenu()

window.requestAnimationFrame(() => {
  startEmojiPrewarm()
})
