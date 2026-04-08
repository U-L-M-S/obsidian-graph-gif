FROM nginx:alpine

RUN apk add --no-cache ffmpeg bash

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY convert.sh /usr/local/bin/convert.sh
RUN chmod +x /usr/local/bin/convert.sh
