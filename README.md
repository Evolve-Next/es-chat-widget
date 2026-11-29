# EasySocial website chat widget

The WhatsApp chat widget for websites of [EasySocial](https://easysocial.io) customers.

It works only with an EasySocial account. To add it to your website, sign in to EasySocial, open
**Integrations → Website Widget**, set it up, and paste the snippet it gives you into your site.

## Where to load it from

The snippet loads the widget from the EasySocial CDN. The same files are also on jsDelivr and unpkg, so you can load
it from either of those instead. Keep your widget token (`t=`) as it is in your snippet:

```html
<!-- EasySocial CDN (the snippet's default) -->
<script src="https://cdn.easysocial.in/es.chat.min.js?t=YOUR_WIDGET_TOKEN"></script>

<!-- jsDelivr -->
<script src="https://cdn.jsdelivr.net/npm/easysocial-chat-widget@1/lib/cdn/es.chat.min.js?t=YOUR_WIDGET_TOKEN"></script>

<!-- unpkg -->
<script src="https://unpkg.com/easysocial-chat-widget@1/lib/cdn/es.chat.min.js?t=YOUR_WIDGET_TOKEN"></script>
```

- Add only the script. It loads its own stylesheet from the same place, and the widget appears once that stylesheet
  has loaded.
- Use the full file path shown above. A bare package link without `/lib/cdn/es.chat.min.js` won't find its token.
- `@1` picks up fixes automatically. jsDelivr and unpkg can take up to a day to serve a new release; pin an exact
  version (for example `@1.0.2`) if you never want it to change.
- For readable, non-minified code, use `es.chat.js` instead of `es.chat.min.js`.

For help, contact [EasySocial support](https://easysocial.io).

© EasySocial. All rights reserved. This package is provided for EasySocial customers and is not licensed for other use.
