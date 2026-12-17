export const spcSpeedBoardPackageFiles = [
  ...['README.md', 'manifest.json', 'background.js', 'eco.js', 'chat.js', 'dock.css',
    'panel.html', 'panel.js', 'panel.css', 'model.js', 'enquiry.js', 'version.js', 'transfer.js',
    'icon-16.png', 'icon-48.png', 'icon-128.png',
    'spc-enquiry-chat-button.webp', 'spc-sidebar-logo.png']
    .map(name => ['tools/eco-spc-speed-board/' + name, name] as const),
  ['src/design-system.css', 'design-system.css'] as const,
  ...['dm-sans.woff2', 'dm-sans-OFL.txt', 'manrope.woff2', 'manrope-OFL.txt']
    .map(name => ['public/fonts/' + name, 'fonts/' + name] as const),
];
