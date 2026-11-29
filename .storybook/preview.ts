import type { Preview } from "@storybook/html-vite";

import "../src/styles/es.chat.scss";

const preview: Preview = {
  parameters: {
    layout: "fullscreen",
    controls: { expanded: true, matchers: { color: /(primary|secondary|foreGround|status)$/i } },
    a11y: { test: "todo" },
  },
};

export default preview;
