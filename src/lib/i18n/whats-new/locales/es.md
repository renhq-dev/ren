---
version: 0.4.0
locale: es
sourceDigest: c2c0f69942e755bfdf9cebefcd82c771a55e29c618a536974e827ede1e9e1b7a
---

### Añadido

- **Localización en nueve idiomas:** usa `ren` en inglés, japonés, español, chino simplificado, chino tradicional, coreano, alemán, francés y portugués de Brasil, con selector de idioma en Ajustes › General › Idioma, arranque sin parpadeos en el idioma elegido, paquetes Apple localizados y notas de novedades traducidas.
- **Bifurcaciones portables entre hosts y traspasos en archivo:** bifurca hilos entre hosts remotos con traspasos portables que limpian rutas locales, sustituye la compactación con LLM por traspasos uniformes respaldados en archivo, inspecciona el alcance y la vista previa de la bifurcación en un diseño limpio sin chips y marca el historial del Turno 1 bifurcado con una línea de capítulo.
- **Botones interactivos de borrador en visualizaciones:** admite botones `data-ren-draft` dentro de visualizaciones integradas y en el diálogo de visualización para rellenar directamente el borrador del editor desde gráficos y diagramas.
- **Icono de gato sentado y arranque unificado en negro:** estrena el nuevo icono de app del gato sentado, la marca de la barra lateral e iconos PWA adaptables junto con superficies de arranque y lanzamiento unificadas en negro puro.
- **Novedades en Ajustes y Selector rápido:** lee las notas de la versión integradas en Ajustes › Acerca de ren o ábrelas directamente desde el Selector rápido.
- **Configuración de worktree en la Barra lateral derecha:** inspecciona y revisa la configuración del worktree (`ren.json`, incluidas configuraciones bloqueadas) directamente desde Ubicación en la Barra lateral derecha y en el diálogo de lectura.
- **Marcadores de compactación en Antigravity:** emite marcadores de capítulo en la línea temporal cuando Antigravity compacta el contexto y limpia las lecturas obsoletas de uso de contexto.
- **Recuperación en primer plano y de red en iOS:** conecta el despertar nativo en primer plano, `NWPathMonitor`, la recuperación del proceso WebContent y el reintento de configuración en iOS para que las conexiones móviles se recuperen con limpieza tras suspenderse o cambiar de red.
- **Hojas móviles de borde a borde y paridad en colores forzados:** extiende las hojas móviles de borde a borde con un degradado inferior en el área segura, coordina fondos compartidos de diálogos entre sustituciones y añade paridad completa de contraste en colores forzados para controles, resaltados de búsqueda y barras de desplazamiento.

### Cambiado

- **Tokens de diseño calibrados para Slate y Black:** alinea la escala neutra de Slate en un eje OKLCH de 262 grados, calibra tintas atenuadas APCA y señales semánticas P3, equilibra las superficies de vidrio flotante de Black, matiza las sombras de Slate y eleva a AA el contraste de los marcadores de posición en Slate.
- **Objetivos de clic estables y ergonomía de diseño:** congela el orden transitorio de listas y selectores durante la interacción para evitar saltos bajo el cursor, elimina cambios de diseño acumulados en comprobaciones de actualización y botones de recarga, estabiliza la Barra lateral derecha acoplada en Nuevo hilo, amplía la zona para soltar elementos en Entrada y alinea los avisos de terminal arriba al centro.
- **Refinamiento de lectura, editor, Git y Ajustes:** mejora la tipografía Markdown, las diferencias y tablas de lectura, los microindicadores de ritmo de Uso, los puntos de actividad frente a los indicadores de controles ocupados, el atenuado del borde superior al deslizar barras laterales, las tarjetas de solicitud, los selectores y el desplazamiento en pantallas bajas dentro de Ajustes y del editor.
- **Rendimiento del hilo principal y línea temporal virtualizada:** mantiene montadas las ventanas virtuales de líneas dentro del margen de sobreescaneo, optimiza el salto entre resaltados de búsqueda, simplifica el parcheo por bloques Markdown y los degradados de desplazamiento, reduce reflujos de arranque y actividad de deslizamiento al pasar el cursor, y elimina código muerto.
- **Refuerzo de seguridad, arquitectura y versión mínima de navegadores:** añade cabeceras de seguridad edge de Fase A, sustituye el servidor WebSocket propio por `ws`, analiza HTML de visualizaciones con `parse5` acotado en profundidad, unifica contratos tipados de HTTP edge y del puente Rust-TS, confina bloques `unsafe` en Rust, eleva el soporte mínimo de navegadores y aplica TypeScript estricto (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) con suites de fuzzing acotadas en frontend, servidor, daemon y capa nativa.

### Corregido

- **Cajones móviles, hojas y navegación:** restaura los gestos de deslizar para abrir y cerrar el cajón izquierdo, protege los gestos de borde sobre desplazadores horizontales, evita cancelaciones y rebotes a mitad del arrastre, usa `replaceState` al cambiar de hilo en móvil y PWA independiente, y mantiene interactivo el fondo durante el cierre por deslizamiento.
- **Fiabilidad en bifurcaciones, editor y línea temporal:** conserva envíos fallidos previos al fusionar, mantiene eliminables las transcripciones rebobinadas, preserva el foco tras Reintentar y al finalizar elementos del menú Esperando a, protege frente a expresiones regulares de búsqueda sobredimensionadas y conteos fraccionarios, y evita regresiones de capacidad o espacios en borradores desde visualizaciones.
- **Ubicaciones, hosts y reconexiones:** espera a que el catálogo del host esté listo antes de mostrar filas de ubicación, mantiene montado el selector de host en teléfono durante desconexiones remotas, refuerza la detección de cortes móviles y la recuperación bloqueada, e informa con claridad de conflictos de Tailscale.
- **Seguridad en Antigravity, traspasos y daemon:** corrige la supresión de uso en compactaciones de Antigravity, el vaciado de envíos de corrección y la deduplicación al terminar turnos, falla en modo seguro ante compactaciones con herramientas, limpia rutas y claves de credenciales en traspasos portables, rechaza refspecs de Git con comodín solo en origen y conserva permisos de archivos.
- **Ajustes, actualizaciones e internacionalización:** conserva la selección de idioma pendiente al remontar Ajustes, mantiene los avisos de error nativos de actualización entre comprobaciones, protege la semántica de entrada IME y los alcances de encabezados de tablas, y conserva espacios y saltos de línea al truncar nombres de archivo.
