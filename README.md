# Pantum BP5200DW — Monitor Centralizado de Métricas USB

Sistema completo para monitorear múltiples computadores Windows con impresoras **Pantum BP5200DW** conectadas por USB:

- **Agente Windows en segundo plano** (`agent/`): corre como Tarea Programada de Windows (oculto / ícono silencioso en la bandeja del sistema, sin avisos ni ventanas emergentes), mantiene una conexión WebSocket saliente con reconexión automática y responde en vivo cuando el servidor solicita un **Scan**.
- **Servidor central + Interfaz Web en tema claro/blanco** (`server/`): listo para desplegar en un VPS con **Coolify** mediante `Dockerfile` o `docker-compose.yml`. Permite ver el estado de todos los PCs conectados y disparar **Scan** individual o **Scan All** bajo demanda.
- **Lógica nativa USB** (`scripts/Pantum-BP5200-Metricas.ps1`): reutiliza `libptcom.dll` y `module_2142.dll` del Status Monitor oficial sin pasar por el spooler ni requerir SNMP/PJL.

## Estructura del proyecto

```text
├── Dockerfile                       # Imagen lista para Coolify / Docker
├── docker-compose.yml               # Composición con volumen persistente
├── .env.example                     # Variables de entorno del servidor
├── server/
│   ├── package.json
│   ├── server.js                    # API REST + WebSocket (/ws/agent y /ws/ui)
│   └── public/                      # Dashboard web (tema claro/blanco)
├── agent/
│   ├── Pantum-Agent.ps1             # Agente en segundo plano (WebSocket + tray silencioso)
│   ├── install-agent.ps1            # Instala e inicia la Tarea Programada de Windows
│   ├── uninstall-agent.ps1          # Detiene y elimina la Tarea Programada
│   └── config.example.json          # Plantilla de configuración del agente
├── scripts/
│   └── Pantum-BP5200-Metricas.ps1   # Consulta directa USB (QueryDynamic + QueryStatic)
└── docs/
    └── Pantum-BP5200-Informe-Tecnico.pdf
```

## 1. Despliegue del servidor en VPS con Coolify

1. En Coolify, crea un nuevo recurso **Application** conectado a este repositorio de GitHub.
2. Selecciona **Build Pack: Dockerfile** (o **Docker Compose**).
3. Configura el puerto expuesto en **`3000`** y el healthcheck en **`/health`**.
4. (Opcional recomendado) En **Environment Variables**, define:
   - `AGENT_TOKEN=tu-token-secreto`
5. (Opcional) En **Storages**, monta un volumen persistente en `/app/data` para conservar las últimas lecturas entre reinicios.
6. Asigna tu dominio con HTTPS (por ejemplo `https://impresoras.tudominio.com`) y haz clic en **Deploy**.

## 2. Instalación del agente en cada PC Windows

En cada computador con la impresora Pantum BP5200DW instalada:

1. Copia las carpetas `agent/` y `scripts/` (o clona este repositorio) en una ruta fija, por ejemplo `C:\PantumMonitor\`.
2. Ejecuta en PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File C:\PantumMonitor\agent\install-agent.ps1 `
  -ServerUrl "wss://impresoras.tudominio.com/ws/agent" `
  -Token "tu-token-secreto" `
  -Device "USB001"
```

Esto crea `agent\config.json`, registra la Tarea Programada `PantumBP5200MetricsAgent` (inicio automático al iniciar sesión, sin ventana, con reinicio automático ante fallos) e inicia el agente inmediatamente.

Para desinstalar:

```powershell
powershell -ExecutionPolicy Bypass -File C:\PantumMonitor\agent\uninstall-agent.ps1
```

## 3. Uso manual del script de métricas

```powershell
# Reporte legible en consola
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Pantum-BP5200-Metricas.ps1

# Salida en formato JSON combinado
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Pantum-BP5200-Metricas.ps1 -Device USB001 -Json
```
