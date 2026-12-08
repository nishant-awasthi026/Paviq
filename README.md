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
  <img alt="three.js" src="https://img.shields.io/badge/three.js-r187-000000?style=flat-square&logo=threedotjs&logoColor=white">
  <img alt="GSAP" src="https://img.shields.io/badge/GSAP-3.15-0AE448?style=flat-square&logo=greensock&logoColor=black">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-image-2496ED?style=flat-square&logo=docker&logoColor=white">
</p>

<p align="center">
  <img src="docs/readme/demo.webp" alt="A visitor on a coffee store's website opens the Paviq chat bubble, asks whether an opened pack can be returned, and gets an answer from the store's policy PDF with the source shown" width="100%">
</p>

Paviq turns your documents into a chat assistant for your website. Upload PDF, Word, Excel, PowerPoint, Markdown or text files, test questions in the Playground and see which passages each answer used, then add the chat bubble to your site with one script tag. The widget only runs on the websites you allow.

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/knowledge-base.webp" alt="Knowledge Base tab with folders, file upload and paste-text panels">
      <p><b>Knowledge Base</b><br>Upload files or paste text, and organise them in folders and tags.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/configuration.webp" alt="Configuration tab with chunking, models, retrieval and system prompt settings">
      <p><b>Configuration</b><br>Five chunking strategies, your embedding and language models, top-k or top-p retrieval, and a system prompt generated from your documents or written by you.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/embed.webp" alt="Embed tab with allowed websites, install snippets and a widget preview">
      <p><b>Embed</b><br>Choose the websites the widget may run on and copy the snippet for HTML, WordPress, Shopify, React, Next.js and more.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/metrics.webp" alt="Metrics tab with conversations, answer rate, tokens, chats per day and engagement">
      <p><b>Metrics</b><br>Conversations, the share answered from your documents, busiest days and hours, topics and token use.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/tutorial.webp" alt="Tutorial tab with a 3D view of the setup steps and an annotated screenshot">
      <p><b>Tutorial</b><br>A five-step guide inside the studio, with a 3D view of the pipeline and annotated screenshots.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/landing.webp" alt="Paviq landing page hero">
      <p><b>Landing page</b><br>Product page with a Playground demo, pricing and FAQ.</p>
    </td>
  </tr>
</table>

<sub>The demo and screenshots use Brew Haven, a fictional coffee store made up for this README. Its answers come from Paviq running on the store's sample documents.</sub>

## Run it

```bash
docker build -t paviq .
docker run -p 8000:8000 --env-file backend/.env -v paviq-data:/app/backend/data paviq
```

`backend/.env` needs `JWT_SECRET_KEY`, `MONGODB_URI`, `Qdrant_Cluster_Endpoint`, `Qdrant_API` and `GroqAPI`. The landing page opens at `http://localhost:8000` and the studio at `/app`.
