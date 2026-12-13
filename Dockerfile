# syntax=docker/dockerfile:1
# RMan API — صورة واحدة متعددة المراحل لـ Coolify.
# سياق البناء = جذر المستودع (Coolify: Base Directory "/" ، Dockerfile Location "/Dockerfile").
#
# مهم: نحافظ على نفس هيكل المستودع داخل الصورة (/app/backend ، /app/frontend ، /app/database)
# لأن app.js يخدم الواجهات من ../../frontend بالنسبة لمجلد src.

FROM node:24-alpine AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine AS runtime
WORKDIR /app/backend

ENV NODE_ENV=production \
    PORT=3000 \
    TZ=Asia/Riyadh

# postgresql-client: لازم لـ database/migrate.sh   |   tini: إيقاف نظيف للحاوية عند الـ redeploy
RUN apk add --no-cache postgresql-client tini

COPY --from=deps /app/backend/node_modules ./node_modules
COPY backend/ ./
COPY frontend /app/frontend
COPY database /app/database

RUN chown -R node:node /app
USER node

EXPOSE 3000

# نفس عقد /health الذي يستخدمه Coolify (لا curl في الصورة).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]

# الهجرات تعمل عند كل تشغيل (آمنة: idempotent + قفل) ثم الخادم.
# البيانات التجريبية تأتي افتراضيًا (هذا إصدار ديمو). عطّلها على الإنتاج الحقيقي
# بمتغير RUN_SEED=false، أو شغّل migrate.sh بلا --with-seed.
# نستدعي migrate.sh عبر sh فلا نعتمد على صلاحية التنفيذ التي قد تضيع عبر Git.
CMD ["sh", "-c", "if [ \"${RUN_SEED:-true}\" = \"false\" ] || [ \"${RUN_SEED:-true}\" = \"0\" ]; then sh /app/database/migrate.sh; else sh /app/database/migrate.sh --with-seed; fi && exec node src/index.js"]
