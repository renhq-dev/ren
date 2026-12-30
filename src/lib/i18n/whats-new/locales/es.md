---
version: 0.6.0
locale: es
sourceDigest: 6aff3428dcd534c5c7cf2ab3e7c66a14c3fb5658d6cf15bfdb0df63f13020118
---

### Añadido

- **Cuentas alternativas de harness:** añade, configura e inicia sesión en cuentas alternativas de harness con directorios gestionados, entornos personalizados, formularios de guardado explícito y atribución de uso por cuenta en Ajustes.
- **Pestañas de terminal instantáneas:** abre nuevas pestañas de terminal al instante y encola lo que escribes mientras se conecta, con Reintentar en línea si falla.
- **Hilos archivados y worktrees entre hosts en el Selector rápido:** explora y busca hilos archivados y worktrees unificados entre todos los hosts conectados.
- **Renombrado del host primario:** renombra el host primario desde Ajustes y sincroniza su nombre visible en todos los clientes.
- **Enrutamiento bidireccional de herramientas de host:** enruta herramientas de agente de vuelta por enlaces de host autenticados con contexto bidireccional entre equipos conectados.
- **Restauración de hilos inactivos y modelos de destino:** restaura la configuración guardada del editor en hilos inactivos con habilidades precargadas y muestra el modelo de destino en los pasos `create_agent`.
- **Detección dinámica de harnesses y seguimiento de cuotas:** descubre modelos y opciones de razonamiento de Claude Code directamente desde la CLI activa, comprueba y actualiza la CLI de Antigravity, consulta la cuota de Antigravity con `agy usage` e informa cuando se agota la cuota premium de GitHub Copilot.

### Cambiado

- **Daemon sincronizado con Paseo `v0.23.0`:** cambia la emulación de terminal a Ghostty VT, migra espacios de trabajo, hilos, recibos y secretos de cuentas gestionadas a SQLite, pagina las líneas temporales con anclas acotadas en lugar de leer todo el historial, transmite colecciones de latidos en vivo y aplica registro, caducidad y revocación de dispositivos en hosts directos.
- **Actualizaciones del host y compatibilidad de iOS separadas:** separa los avisos de versión del host de las comprobaciones nativas de compatibilidad en iOS (`minNativeApi`) y saca las compilaciones de TestFlight de los lanzamientos por etiqueta.
- **Revisión integral de textos y configuración:** unifica terminología y redacción en los nueve idiomas, agrupa las acciones de recuperación en la configuración inicial y pule la bienvenida, rutas de diálogo, formularios de Ajustes y diagnósticos en paneles estrechos.
- **Streaming, teclado de iOS y animaciones más fluidos:** agrupa las apariciones de palabras durante el streaming, libera animaciones interrumpidas o fuera de pantalla, almacena en caché la geometría del visor y los cajones, coordina el movimiento del teclado en iOS desde su posición en reposo y reduce el trabajo en el hilo principal durante sesiones largas.

### Corregido

- **Vistas de imagen de Codex y medios locales:** integra los elementos `imageView` de Codex en pasos de lectura con instantáneas en vivo indexadas por hash de contenido, respeta rutas `worktrees.root` personalizadas, sirve `paseo-attachments` como medios locales y recupera respuestas finales perdidas de Codex al recargar.
- **Estabilidad del teclado y del editor en iOS:** mantiene firme el editor cuando aparecen o desaparecen sugerencias de pegado reciente, publica el estado del teclado antes de redimensionar y mantiene alineadas las barras inferiores que se expanden.
- **Resiliencia multihost y caídas de pares:** retiene limpiamente los subagentes durante caídas de hosts remotos, conserva avisos anidados, aísla clientes enrutados y subidas, y garantiza la procedencia del host y la vigencia de rutas tras reconexiones.
- **Fiabilidad de harnesses, dictado e interfaz:** conserva directorios de cuenta durante la recuperación de inicio de sesión, restaura las descargas locales de dictado Parakeet v3 con supervisores de worker serializados, mantiene inmóvil el último mensaje ante avisos superiores y cambios de tamaño de superposiciones, ajusta al instante las filas seleccionadas y protege mediciones de desplazamiento y hojas con pruebas de fuzzing.
