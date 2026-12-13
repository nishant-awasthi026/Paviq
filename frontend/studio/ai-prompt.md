# Add the Paviq chat widget to this website

## What Paviq is
Paviq is a chat assistant for websites. Its owner uploads documents (policies, FAQs, price lists, manuals) in Paviq Studio, and the widget answers visitors' questions from those documents only, and can show the passages each answer came from. When the documents don't cover a question, it's instructed to say so instead of guessing.

The widget is one script tag. It draws its own chat button and chat window inside a Shadow DOM, so this site's CSS can't change it and its CSS can't leak into the site. The documents, the answers and the widget's appearance are managed in Paviq Studio, not in this codebase.

## Your task
1. Work out how this project renders its pages: plain HTML, a shared layout or footer template, a framework's root layout, or a CMS theme.
2. Add the widget once, so it loads on every page:

```html
<script src="https://paviq-server.invalid/static/widget.js" data-paviq-id="pvq_live_YOUR_WIDGET_KEY" defer></script>
```

Where it goes, by platform:
- Plain HTML or a static site generator: just before </body>, in the shared footer or layout template if there is one.
- React (Vite or Create React App): index.html, just before </body>.
- Next.js App Router: <Script> from next/script in app/layout.tsx, with strategy="afterInteractive". Pages Router: pages/_app.tsx.
- Nuxt: app.head.script in nuxt.config.ts, as { src, "data-paviq-id": KEY, defer: true }.
- Vue (Vite), Angular or SvelteKit: index.html, src/index.html or src/app.html, just before </body>.
- WordPress: a header-and-footer plugin's footer box, or the theme's footer.php before </body>.
- Shopify: layout/theme.liquid, just above </body>.
- Wix, Squarespace or Webflow: the site's custom code setting for the end of the body (footer code).
- Google Tag Manager: a Custom HTML tag on All Pages that sets window.PaviqSettings = { id: KEY } and then loads widget.js.

3. Keep it to one tag per page, and load widget.js from the URL above rather than copying it into the project or bundling it.
4. If the site sends a Content-Security-Policy (an HTTP header or a <meta http-equiv> tag), add https://paviq-server.invalid to script-src and connect-src.

## Facts to rely on
- data-paviq-id is a public key and is safe in client code. It only works on the websites on the widget's allowed list (Paviq Studio → Embed → Allowed websites). Requests from any other website are refused, so a copied tag doesn't work elsewhere.
- Allowed-list entries are host names: example.com also covers www.example.com, *.example.com covers every subdomain, and localhost:3000 allows a local dev server on that port. You can't add an entry from the code: if this site's address isn't covered, tell me exactly which entry to add.
- Pages opened straight from a file (file://) can't load the widget. Test through a local server.
- The title, greeting, colour, corner (left or right), light or dark theme and suggested questions are set in Paviq Studio. Don't restyle the widget with CSS.
- Optional JavaScript API, once the script has loaded: Paviq.open(), Paviq.close(), Paviq.toggle(), Paviq.reset() and Paviq.destroy(), plus the window events paviq:ready, paviq:open and paviq:close. Use them only if the site wants its own "Chat with us" button.
- This prompt has a placeholder key (pvq_live_YOUR_WIDGET_KEY). Ask me for the real one: it starts with pvq_live_ and is shown in Paviq Studio → Embed.

## Check your work
Run the site and open a page from an allowed address: a round chat button appears in a bottom corner. If it doesn't, read the browser console. The widget logs a message starting with [Paviq] that says why, for example that the address isn't on the allowed list.

Paviq docs: https://paviq-server.invalid/docs
