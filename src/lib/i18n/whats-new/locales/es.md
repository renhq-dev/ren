---
version: 0.7.0
locale: es
sourceDigest: 041dd45b7ab214fd15f474033e3a91bccc56950df68a3fd18017430ec8e48ae5
---

### Añadido

- **Flujos de trabajo nativos:** ejecuta flujos de trabajo reutilizables de JavaScript en QuickJS con reproducción persistente en SQLite, reutilización de workers entre ubicaciones, historial y reanudación persistentes, veredictos y resultados sin procesar, progreso en directo en la Barra lateral derecha y la línea temporal, y la habilidad integrada `ren-workflow`.
- **Enjambres nativos:** coordina hilos pares dentro de un mismo worktree mediante un tablero SQLite por host con commits de Git serializados, un diálogo de tablero adaptable, inspección de pares en segundo plano y resumen de bloqueos del coordinador en las barras laterales izquierda y derecha.
- **Hosts gestionados y actualizaciones de flota:** publica runtimes de host firmados y notarizados para Apple silicon y Linux con reversión automática, configuración integrada en Mac (Usar este Mac) y migración desde npm en `ren.app`, actualizaciones al quedar inactivo iniciadas por el usuario y control de actualizaciones de flota multihost en Ajustes › Hosts.
- **Listas de tareas en directo y salto a la respuesta:** consulta la lista de tareas en directo del turno activo desde un menú desplegable en la fila de estado y salta directamente al inicio de la última respuesta en hilos largos.
- **Cambio de host primario en Mac y Barra lateral derecha dividida:** elige y recuerda un host primario remoto desde Ajustes › Hosts en `ren.app` y consulta Iniciado por separado de Subagentes en la Barra lateral derecha.
- **Hilos singleton y reutilización de espacios locales:** evita la creación concurrente duplicada de hilos con `singletonKey` en `create_agent` y reutiliza directorios locales existentes mediante `reuseExisting` en `create_workspace`.

### Cambiado

- **Migración a Solid 2 y reactividad más estricta:** el frontend migra a Solid 2.0.6 con derivación de estado en el primer renderizado, reconciliación estable de listas, medición de texto y pestañas antes del primer pintado y menor sobrecarga reactiva en la línea temporal, el compositor y las filas de actividad.
- **Daemon sincronizado con Paseo `v0.23.3`:** pagina el descubrimiento y el historial de hilos mediante consultas SQLite indexadas, reduce la amplificación de escritura en SQLite al actualizar hilos, abre conexiones de llamadas de plugins bajo demanda, comparte enlaces de invitación directos cuando un listener loopback aparece primero y permite a los plugins crear espacios sin proyecto.
- **Encabezado esmerilado del escenario y tarjetas de lectura unificadas:** rediseña el encabezado de cristal esmerilado del escenario con desenfoque de borde refinado y un medidor de contexto solo de anillo, unifica el espaciado y los controles de copia en tarjetas de flujos de trabajo, mensajes y barra lateral, colapsa por defecto las tarjetas de flujos en la barra lateral y establece `render_visual` en modo estático por defecto.
- **Vuelo del teclado en iOS y entrega de avisos de servicio:** mejora el vuelo nativo del teclado en iOS con cierre interactivo desde las vistas desplazables y recuperación asíncrona del foco en el compositor, dirige los avisos de flujos de trabajo y servicios a los turnos activos sin barrer los mensajes humanos en cola y añade manejo persistente de `Enter` en el compositor.

### Corregido

- **Desplazamiento de la línea temporal, streaming y estabilidad del foco:** cede el seguimiento y el desplazamiento suave al tacto y la rueda nativos, asienta deslizamientos interrumpidos y ajustes de reducción sin saltos, preserva filas de herramientas en directo, listas y foco entre actualizaciones y cambios de hilo, y evita dobles anillos de foco en campos compuestos.
- **Avisos sin conexión de hosts, vistas previas y fiabilidad del compositor:** unifica los avisos de desconexión de hosts manteniendo en caché la actividad y las líneas temporales tras reconectar, recupera el botón Enviar y el selector de ubicación al crear hilos en iOS, mantiene estable el compositor al detener el dictado y abre correctamente enlaces simbólicos entre directorios, vídeos de pares y enlaces relativos en la línea temporal.
- **Harnesses, entrega de mensajes y durabilidad del daemon:** guarda los envíos directos antes de cargar el historial manteniendo recibos reintentables y el orden de cambios de harness retenidos por Detener, mantiene en marcha los mensajes en cola en harnesses sin modos, permite rebobinar hilos tras recoger sesiones inactivas, renueva la autenticación caducada de uso de Codex ante HTTP 401 y separa puestos de Codex Business, y corrige la recarga, desarchivado y reanudación de proveedores personalizados en Codex, fallos al preparar consultas en Claude, conducción de turnos autónomos en OMP, esfuerzos ACP de CodeBuddy y argumentos anulados de ACP.
- **Flujos de trabajo, enjambres y empaquetado:** reinicia las fases en bucle de los flujos con títulos de workers sincronizados y lecturas entre hilos, fija los commits de enjambres a la rama de Git activa, elimina los metadatos AppleDouble de los paquetes de host para macOS y permite ejecutar `pnpm run deploy` desde worktrees enlazados de la copia principal propietaria.
