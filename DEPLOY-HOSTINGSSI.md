# Despliegue en HostingSSI

Guía para migrar el servidor de AGAR.IO-CASH a un VPS de HostingSSI.

## Requisitos previos (en tu PC local)

1. Tener el acceso SSH al VPS HostingSSI (IP, usuario `root`, contraseña/clave).
2. Tener el archivo `service-account.json` de Firebase (ya está en tu PC, no se sube a Git).
3. Git instalado (o subir el código por otro medio).

## Paso 1: Conectar al VPS

Desde tu PC (PowerShell):

```bash
ssh root@TU_IP_DEL_VPS
```

Te pedirá la contraseña (o usa tu clave SSH).

## Paso 2: Instalar Node.js 20 + PM2 (una sola vez)

Dentro del VPS:

```bash
# Actualizar e instalar Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs git

# Verificar
node -v
npm -v

# Instalar PM2 (para que el servidor quede corriendo siempre)
sudo npm install -g pm2
```

## Paso 3: Subir el código

Desde tu PC, subir el proyecto al VPS (reemplaza la IP):

```bash
# Opción A: con git (recomendado si ya está en GitHub)
ssh root@TU_IP "git clone https://github.com/proyectoscristofer/AGARIO.git /opt/agario"

# Opción B: con scp (copia los archivos)
scp -r C:\Users\cristofer\agariio\server C:\Users\cristofer\agariio\package.json root@TU_IP:/opt/agario/
```

## Paso 4: Configurar Firebase

En el VPS, crear el archivo de la service account:

```bash
ssh root@TU_IP "mkdir -p /opt/agario"
# Subir la service account desde tu PC
scp C:\Users\cristofer\agariio\service-account.json root@TU_IP:/opt/agario/
```

Luego dentro del VPS:

```bash
cd /opt/agario
npm install
```

## Paso 5: Configurar variable de entorno y arrancar con PM2

Crear un archivo de entorno en el VPS:

```bash
cat > /opt/agario/.env << 'EOF'
FIREBASE_SERVICE_ACCOUNT=$(cat /opt/agario/service-account.json | tr -d '\n')
EOF
```

> ⚠️ **Importante**: el `.env` contiene el JSON con comillas escapadas (`\"` y `\n`), por lo que **no se puede cargar con `source`** en bash (falla con "command not found"). Usa el script `bootstrap.js` que lo parsea correctamente:

```bash
cd /opt/agario
pm2 start bootstrap.js --name agario --time

# Guardar la configuración para que arranque al reiniciar el VPS
pm2 save
pm2 startup
```

## Paso 6: Configurar nginx + SSL

1. El servidor escucha en el puerto **3000**.
2. Configura nginx como proxy inverso con WebSocket (ver `/etc/nginx/sites-available/ws-agario`):

```nginx
server {
    server_name ws.agariocash.com;

    # WebSocket + HTTP proxy al servidor Node
    location /socket.io/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Origin $http_origin;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 86400;
        proxy_send_timeout 86400;
        proxy_connect_timeout 60;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60;
    }

    listen 443 ssl; # managed by Certbot
    ssl_certificate /etc/letsencrypt/live/ws.agariocash.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ws.agariocash.com/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
}
```

3. Emite el certificado SSL con certbot:

```bash
certbot --nginx -d ws.agariocash.com --non-interactive --agree-tos -m admin@agariocash.com --redirect
```

## Paso 7: Actualizar el frontend

En `public/config.js`, cambia la URL del servidor:

```js
window.SERVER_URL = 'https://ws.agariocash.com';
```

Y despliega el frontend a Vercel (desde la carpeta `public`):

```bash
cd public
vercel --prod --yes
```

## Notas

- **Región**: HostingSSI ofrece VPS en Caracas → excelente latencia para jugadores venezolanos (~5-20ms).
- **Puerto**: el juego se sirve por el puerto 443 con SSL vía nginx.
- **Actualizaciones**: para subir cambios, `git pull` en el VPS y `pm2 restart agario`.
- **Service account**: NUNCA subas `service-account.json` a Git (ya está en `.gitignore`).
- **DNS**: `ws.agariocash.com` → `166.1.85.239` (registro A en Vercel DNS). Usa un subdominio nuevo para evitar cachés DNS viejas.
- **Caché DNS**: si el navegador falla con `ERR_CONNECTION_CLOSED`, verifica que `api.agariocash.com` resuelva a la IP correcta (`Resolve-DnsName api.agariocash.com -Server 8.8.8.8`). Si da una IP vieja, limpia la caché (`ipconfig /flushdns`) o usa el subdominio `ws.agariocash.com`.