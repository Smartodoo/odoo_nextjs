# Build context is nextjs-app/. The build needs a reachable Odoo for ISR
# prerenders, which a docker build cannot see — so the image only installs
# dependencies; build happens at container start, when odoo:8069 is up.
# Good enough for a rehearsal; a real pipeline builds against the live ERP
# (or a snapshot) before `next start`, exactly like the deploy order in
# RUNBOOK.md section 2.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
CMD ["sh", "-c", "rm -rf .next/cache && npm run build && npx next start -p 3100"]
