# Obsidian Graph Animation

Self-hosted animated Obsidian graph view for embedding in GitHub READMEs.

Served at: `https://obsidian.uinclis.de`

## Quick Start

### 1. Record the graph animation

- Open Obsidian → Graph View → click the **magic wand** icon (Display section) to start the timelapse
- Record with **ScreenToGif** or **OBS** (save as MP4)
- Place the recording in the `recordings/` folder

### 2. Build & start the container

```bash
docker compose up -d --build
```

### 3. Convert inside the container

```bash
docker exec obsidian-graph convert.sh /recordings/graph.mp4

# Custom resolution and fps:
docker exec obsidian-graph convert.sh /recordings/graph.mp4 1400 20
```

Output lands in `public/` and is immediately served by nginx.

### 4. Embed in GitHub README

```html
<img src="https://obsidian.uinclis.de/graph.webp" alt="Obsidian Graph" width="800">
```

## Nginx Reverse Proxy

Add to your existing nginx proxy config on the server:

```nginx
server {
    listen 443 ssl;
    server_name obsidian.uinclis.de;

    ssl_certificate     /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://localhost:8920;
        proxy_set_header Host $host;
    }
}
```

## File Structure

```
Obsidian-Graph/
├── Dockerfile           # nginx + ffmpeg
├── docker-compose.yml   # container config
├── nginx.conf           # static file serving
├── convert.sh           # ffmpeg conversion script
├── recordings/          # drop screen recordings here
└── public/              # served files (webp, gif)
```
