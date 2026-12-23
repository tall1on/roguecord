import tailwindcss from '@tailwindcss/postcss'

// The emoji picker ships global `.flex`, `.hidden`, ... rules. Outside a layer they win over every Tailwind class,
// so `phone:hidden` and the like would stop working as soon as the picker has loaded.
const layerEmojiPicker = {
  postcssPlugin: 'layer-emoji-picker',
  Once(root, { AtRule }) {
    if (!root.source?.input.file?.includes('twemoji-picker')) return
    const layer = new AtRule({ name: 'layer', params: 'components', source: root.source })
    layer.append(root.nodes)
    root.append(layer)
  }
}

export default {
  plugins: [tailwindcss(), layerEmojiPicker]
}
