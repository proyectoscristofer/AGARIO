# Dockerfile para el backend del juego agar.io
# Se despliega en Cloud Run
FROM node:22-alpine

WORKDIR /app

# Copiar package.json y package-lock.json
COPY package*.json ./

# Instalar dependencias de producción
RUN npm install --omit=dev

# Copiar el código del servidor
COPY server ./server

# Puerto que usa Cloud Run
ENV PORT=8080
EXPOSE 8080

# Iniciar el servidor
CMD ["node", "server/index.js"]