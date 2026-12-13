<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/logo-dark.png">
    <img src="docs/readme/logo-light.png" alt="Paviq" width="240">
  </picture>
</p>

<h3 align="center">A chatbot for your website that answers only from your docs.</h3>

<p align="center">
  <img alt="Python 3.15" src="https://img.shields.io/badge/Python-3.15-3776AB?style=flat-square&logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.165-009688?style=flat-square&logo=fastapi&logoColor=white">
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-Atlas-47A248?style=flat-square&logo=mongodb&logoColor=white">
  <img alt="Qdrant" src="https://img.shields.io/badge/Qdrant-vector%20search-DC244C?style=flat-square&logo=qdrant&logoColor=white">
  <img alt="Groq" src="https://img.shields.io/badge/Groq-LLM-F55036?style=flat-square">
  <img alt="Sentence Transformers" src="https://img.shields.io/badge/Sentence%20Transformers-embeddings-FFD21E?style=flat-square&logo=huggingface&logoColor=black">
  <br>
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black">
  <img alt="three.js" src="https://img.shields.io/badge/three.js-r187-000000?style=flat-square&logo=threedotjs&logoColor=white">
  <img alt="GSAP" src="https://img.shields.io/badge/GSAP-3.15-0AE448?style=flat-square&logo=greensock&logoColor=black">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-image-2496ED?style=flat-square&logo=docker&logoColor=white">
</p>

<p align="center">
  <img src="docs/readme/demo.webp" alt="A 70-second walkthrough. It opens on Paviq's one-liner, then five steps. 1, Add your documents: a store's policy PDF is uploaded to Paviq Studio and indexed. 2, Tune it, or don't: the prompt Paviq writes from the documents. 3, Ask it a question: the Playground answers a question about returning an opened pack of coffee and ranks the passages it used, then marks a question the documents don't cover as a knowledge gap. 4, Put it on your site: the store's website is allowed and the HTML snippet is copied. Its two lines are pasted into the site's index.html in a code editor, just before the closing body tag, and saved. After a refresh the chat bubble appears and answers a visitor. The same snippet on another shop's website shows no chat bubble, and that website is listed as refused. 5, See what to add next: Metrics shows the question the documents didn't cover. It ends on the Paviq logo, the one-liner and the GitHub address." width="100%">
</p>

<p align="center"><sub>Walkthrough, 1:10. <a href="docs/readme/demo.mp4">Watch the MP4 with sound</a> (1920&nbsp;×&nbsp;1080).</sub></p>

Paviq turns your documents into a chat assistant for your website. Upload PDF, Word, Excel, PowerPoint, Markdown or text files, test questions in the Playground and see which passages each answer used, then add the chat bubble to your site with one script tag. The widget only runs on the websites you allow. Building with Claude Code, Cursor or Codex? Copy a prompt from the studio or the docs that tells the tool what Paviq is and how to install the widget.

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/playground.webp" alt="Playground with a delivery question answered and its Composition panel listing five source passages, each with a folder colour, relevance bar and score">
      <p><b>Playground</b><br>Ask what your visitors would ask. Each answer lists the passages it was made from, ranked by similarity score and coloured by folder.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/knowledge-base.webp" alt="Knowledge base with document, folder and passage counts, a colour-coded folder tree and the document table">
      <p><b>Knowledge base</b><br>Upload files or paste text, and organise them in folders and tags.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/configuration.webp" alt="Configuration with the assistant's name, tone and role, the resulting system prompt and retrieval settings">
      <p><b>Configuration</b><br>Five chunking strategies, your embedding and language models, top-k or top-p retrieval, and a system prompt generated from your documents or written by you.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/embed.webp" alt="Embed install section with platform tabs, the script tag, a Copy prompt button for AI coding tools and a widget preview">
      <p><b>Embed</b><br>Choose the websites the widget may run on, then copy the snippet for HTML, WordPress, Shopify, React, Next.js and more, or a prompt for Claude Code, Cursor or Codex.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/metrics.webp" alt="Metrics with conversations, questions, answer rate and token use, a knowledge gap and chats per day">
      <p><b>Metrics</b><br>Conversations, the share answered from your documents, the questions it couldn't answer, busiest days and hours, topics and token use.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/docs.webp" alt="Paviq documentation page with section navigation, an example answer and its source passage, and a Copy prompt card">
      <p><b>Documentation</b><br>Guides, widget options and the REST API at <code>/docs</code>, with search and a prompt for AI coding tools.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/tutorial.webp" alt="Tutorial with a 3D view of the setup steps and an annotated screenshot">
      <p><b>Tutorial</b><br>A five-step guide inside the studio, with a 3D view of the pipeline and annotated screenshots.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/landing.webp" alt="Paviq landing page hero">
      <p><b>Landing page</b><br>Product page with a live demo, how it works, pricing and FAQ.</p>
    </td>
  </tr>
</table>

<sub>The demo and screenshots use Brew Haven, a fictional coffee store made up for this README. Its answers come from Paviq running on the store's sample documents. Northside Beans, the second store in the demo, is made up too: it stands in for a website that copied the script tag. The code editor is a plain stand-in made for the demo.</sub>

## Run it

```bash
docker build -t paviq .
docker run -p 8000:8000 --env-file backend/.env -v paviq-data:/app/backend/data paviq
```

`backend/.env` needs `JWT_SECRET_KEY`, `MONGODB_URI`, `Qdrant_Cluster_Endpoint`, `Qdrant_API` and `GroqAPI`. The landing page opens at `http://localhost:8000`, the studio at `/app` and the documentation at `/docs`.

Without Docker, build the studio once (Node 24), then start the server (Python 3.15):

```bash
cd frontend/studio && npm install && npm run build && cd ../..
pip install -r requirements.txt
cd backend && python main.py
```

Tests: `pip install -r requirements-dev.txt`, then `python -m pytest tests` from `backend/`. They run on in-memory stand-ins for MongoDB, Qdrant, Groq and the embedding model, so they need no accounts.

## Project structure

```text
backend/          FastAPI server
  routes/         REST endpoints: accounts, knowledge base, RAG settings and chat, widget, metrics, public widget API
  services/       RAG pipeline (chunking, embeddings, retrieval, Groq), knowledge base, widgets, metrics
  tests/          pytest suite
frontend/
  public/         Served at /static: the landing page, the chat widget (widget.js), fonts and logos
  studio/         The studio and the docs page: React, TypeScript and Vite, built into public/studio
  landing-css/    Tailwind build for the landing page's stylesheet
docs/readme/      Screenshots and the demo video in this README
Dockerfile        Builds the studio, then runs the server on CPU
```
