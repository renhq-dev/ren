---
version: 0.5.0
locale: es
sourceDigest: 7eb7a470a684ef447a82b9968e84c3afad79c102aa39cf97055f5e3aa1b8e8df
---

### Añadido

- **Contexto multihost y exploración de ubicaciones entre hosts:** muestra el contexto del host en hilos, Ajustes, Git, terminales y vistas previas de archivos, distingue los hosts de las cuentas con un editor simplificado y explora y busca ubicaciones entre hosts conectados antes de elegir.
- **Valores predeterminados de proyecto y checkout:** define valores predeterminados por host para nuevos hilos en proyectos y checkouts (limitados a perfiles guardados) y resuelve un único proyecto destacado global por borrador.
- **Estado de enlace y control de delegación de la barra lateral:** inspecciona el estado de enlace de hosts remotos con diagnósticos saneados, gestiona la delegación de la barra lateral separada del enrutamiento de hosts y reproduce ediciones de carpetas sin conexión con alias secuenciados y límites de lote.
- **Resaltado de tokens cambiados y filtro de espacios en Git:** resalta los tokens modificados dentro de las filas de diferencias de Edición y Git, y muestra los cambios de espacios en blanco de forma predeterminada con un filtro persistente.
- **Controles de latidos en la Barra lateral derecha:** inspecciona y ejecuta los latidos de un hilo directamente desde Segundo plano en la Barra lateral derecha.
- **Recuperación de mensajes anteriores y elevación de mensajes entrantes:** recupera solicitudes anteriores en el editor sin paginar la línea temporal y eleva los mensajes entrantes del hilo al llegar.
- **Adjuntos MCP remotos y enrutamiento de herramientas por host:** adjunta archivos del llamante a solicitudes MCP de hilos locales y remotos, y enruta las herramientas `archive` y `cancel` a los hosts remotos conectados.

### Cambiado

- **Inicio más rápido, línea temporal virtualizada y paquetes más ligeros:** difiere paneles secundarios, resultados del selector y visualizaciones, divide la Barra lateral derecha, acota las cachés de sesión, mantiene estables las filas virtuales de la línea temporal entre actualizaciones, deja inactivos los cajones móviles cerrados en iOS, transmite informes de uso remotos y recorta el empaquetado del daemon (excluyendo la galería de diseño en producción).
- **Límites de fallos reforzados y autorización nativa de comandos:** refuerza los límites ante fallos en analizadores, visualizaciones, servidor y shell mediante fuzzing, verifica la autorización nativa de comandos con un visitante AST de `syn` y ofrece diagnósticos de fallo copiables junto a Recargar cuando falla el arranque.
- **Arrastre más preciso y árboles de subagentes más limpios:** asienta los hilos arrastrados en la sangría de la fila con resaltado del grupo de origen e insignias de estado visibles, retira los hilos archivados del árbol de subagentes y normaliza alturas de encabezado de diálogos, márgenes de esquina, alineación de indicadores y espaciado móvil de pasos.

### Corregido

- **Recuperación multihost, enrutamiento y reproducción sin conexión:** mantiene estables hilos remotos, avisos, controles del editor, destinos, terminales y catálogos de borradores ante reconexiones tras reposo, recuperación de rutas y reinicios de hosts; traduce menciones remotas, historial del editor y enlaces de mensajes al marco del host primario; y preserva la identidad de carpetas y ediciones sin conexión ante reproducciones interrumpidas.
- **Foco de teclado y accesibilidad:** preserva el foco al cambiar de hilo, eliminar filas, cerrar superposiciones apiladas, menús y toques, respeta la pérdida deliberada de foco cuando cambian los elementos navegables, vincula controles con sus paneles y mantiene legibles acciones y estados traducidos en pantallas estrechas.
- **Fiabilidad del editor, Git, línea temporal, voz y Ajustes:** aísla borradores, recuperación de mensajes, acciones de cola y cargas de checkout de Git entre cambios; mantiene fuera del historial activo y paginado los mensajes rebobinados; libera el dictado interrumpido y refuerza la recuperación del Visor de medios; desarma confirmaciones de habilidades ocultas y preserva horarios de programaciones y borradores de cuentas.
- **Resiliencia del daemon, servidor y capa nativa:** conserva anclajes de servidor válidos y archivos multimedia guardados cuando falla una operación nativa, cierra túneles bloqueados y limpia comandos agotados en el servidor, cancela trabajos retirados de seguimiento e hilos, valida envíos MCP de archivos con detección MIME de imágenes rasterizadas y aísla resultados de limpieza local y búsquedas de padres al desvincular.
