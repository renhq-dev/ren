---
version: 0.3.0
locale: es
sourceDigest: 7d121bcbec0746d66dfb3204d8ab3db4094d57a0b1ff5529f17d5a08fb9356fd
---

### Añadido

- **Modo de superficie Black:** elige entre Slate y la nueva superficie oscura Black, con una jerarquía de elevación renovada y visualizaciones integradas que se adaptan al tema.
- **Árbol de subagentes y navegación de lectura unificada:** inspecciona subagentes activos, en espera y completados (incluidos los del harness y los archivados) en un único árbol, muévete entre ellos desde la hoja de lectura o el Selector rápido, y regresa desde la cápsula unificada de volver en la barra de título del hilo.
- **Diálogo de novedades:** lee sin conexión las notas de la versión en ejecución desde Ajustes › Acerca de o desde el aviso de actualización en la Barra lateral izquierda.
- **Árbol de archivos de Git y orden inteligente de cambios:** explora Cambios en un árbol de archivos compacto o en una lista plana desde el panel unificado de Vista, ordena diffs con el orden inteligente desde el selector de orden y recorre diferencias en móvil con el control deslizable de Git.
- **Atajo para archivar hilos:** archiva el hilo actual desde el teclado, respetando los paneles abiertos y manteniendo la continuidad del foco.
- **Actualización automática de la copia principal inactiva:** actualiza automáticamente la copia principal de un proyecto cuando su último hilo activo pasa a inactivo.
- **Reenvío de CLI:** ejecuta subcomandos de `ren-daemon` directamente a través de `ren`.
- **Diagnósticos de harness sin resolver:** muestra los problemas pendientes de los harness directamente en el panel emergente de Uso.
- **Arrastrar hilos iniciándose:** arrastra y organiza hilos en la Barra lateral izquierda mientras todavía están iniciándose.

### Cambiado

- **Experiencia de nuevo hilo:** usa el lienzo centrado de Nuevo hilo como estado vacío con una franja de ubicación sin bordes, eliminando la fila temporal de borrador en la barra lateral y las secciones pasivas de la barra lateral derecha.
- **Mosaicos multimedia y visor unificado:** unifica los mosaicos de imágenes y vídeos adjuntos con límites del escenario, un visor multimedia con zoom unificado (incluido el zoom con trackpad en iOS) y retención de foco por teclado.
- **Sistema de anillos de foco de tres niveles y ergonomía de teclado:** incorpora un sistema de foco de tres niveles (controles en línea, paneles con marco y regiones con desplazamiento acotado), tabindex móvil en listas y menús, protección contra Enter mantenido, anuncios en vivo para copias y confirmaciones, y descripciones emergentes que no bloquean clics.
- **Carril permanente de copia y diseño refinado:** sustituye los botones de copia al pasar el cursor por un carril discreto y permanente, mejora el vidrio flotante de Slate y el contraste AA, unifica los distintivos de esquina, muestra tarjetas editoriales de error en la línea temporal y reemplaza la marca de inicio por un icono de app mecanizado.
- **Rendimiento de animaciones y renderizado:** abre al instante los paneles activados por teclado mientras ajusta los resortes del puntero, reduce recálculos de diseño en la línea temporal, las barras laterales, el editor y los paneles emergentes, y aísla el seguimiento reactivo para eliminar propagaciones O(N).
- **Refuerzo del servidor, hosts y capa nativa:** aplica políticas de seguridad tipadas en rutas edge y mapas de comandos nativos, persiste `lastUsage` en los hilos guardados, unifica la propiedad de configuración por host y refuerza los lints de Rust/Clippy con bloqueos seguros frente a pánicos y pruebas de sincronización ACL.

### Corregido

- **Recuperación ante desconexiones durante el envío:** recupera mensajes en vuelo tras desconexiones mediante acuses de recibo, lápidas de cola e indicadores de rechazo en red para que un envío fallido nunca se confirme por error ni bloquee reintentos.
- **Continuidad de subagentes y línea temporal:** mantiene visibles y navegables los subagentes del harness fallidos dentro de subagentes archivados, elimina el bloqueo de rueda para encadenar el desplazamiento en detalles de herramientas, conserva la continuación de cuota entre separadores y corrige el parpadeo de altura y las bandas laterales en vistas previas de vídeo.
- **Fiabilidad de la barra lateral y la configuración de hosts:** conserva la ubicación y los fijados de los hilos al eliminar una carpeta, reintenta la lectura de configuración de hosts remotos al reconectar y corrige la limpieza de carpetas de borradores entre pestañas.
- **Mejoras de teclado, IME y respuesta táctil:** mantiene la continuidad del foco en transiciones asíncronas, diálogos y confirmaciones armadas (cancelándolas todas con un solo Escape), protege la composición IME y las pulsaciones repetidas de Enter, y asegura áreas táctiles separadas de altura completa en las cápsulas divididas del teléfono.
- **Visualizaciones, terminales y medios locales:** resincroniza las paletas de terminales al reconectar, aísla las URL de imágenes locales del visor frente a la caché de miniaturas de WebKit, limpia atributos data no confiables de Markdown y mantiene sincronizados los degradados de desplazamiento al escribir en áreas de texto.
