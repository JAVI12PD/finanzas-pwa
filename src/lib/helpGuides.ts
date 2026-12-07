export type HelpGuideKey =
  | 'sync_auto'
  | 'sync_start_date'
  | 'sync_backfill'
  | 'settle_debts'
  | 'csv_settleup_reupload'
  | 'settleup_sync_and_bank_match'
  | 'split_expense_mode'
  | 'dashboard_liquidity_split'
  | 'bank_upload_vs_revert'
  | 'tx_types_refund_transfer'
  | 'bank_csv_badges'
  | 'planning_rules_and_initial';

export interface HelpTopic {
  key: HelpGuideKey;
  section: 'Grupos y Settle Up' | 'Resumen y Liquidez' | 'Movimientos y Bancos' | 'Ajustes y Reglas';
  shortLabel: string;
  title: string;
  summary: string;
  whenToUse: string[];
  avoidWhen: string[];
  example: string;
}

export const HELP_TOPICS: Record<HelpGuideKey, HelpTopic> = {
  sync_auto: {
    key: 'sync_auto',
    section: 'Grupos y Settle Up',
    shortLabel: 'Sync automático',
    title: 'Sincronizar automáticamente (Grupo → Finanzas)',
    summary:
      'Envía únicamente tu parte real de cada gasto compartido a la cuenta financiera que elijas. Nunca copia lo que consumen los demás ni duplica los pagos de "Saldar deuda".',
    whenToUse: [
      'Cuando quieres que tus gastos compartidos (compras, cenas, viajes, casa) cuenten de forma automática en tus estadísticas personales.',
      'Solo debes conectarlo a una cuenta tuya (por ejemplo tu cuenta Personal).',
    ],
    avoidWhen: [
      'No conectes dos cuentas distintas al mismo grupo.',
      'Si el grupo es solo un borrador o prueba puntual que no quieres reflejar en tu patrimonio, déjalo desactivado.',
    ],
    example:
      'Si en un grupo registráis una cena de 60,00 € entre 2 personas, en tus Finanzas personales aparecerá automáticamente un gasto de -30,00 € (solo tu parte).',
  },

  sync_start_date: {
    key: 'sync_start_date',
    section: 'Grupos y Settle Up',
    shortLabel: 'Fecha de corte',
    title: 'Fecha de corte: "Solo sincronizar gastos con Finanzas desde"',
    summary:
      'Define desde qué día empiezan a copiarse gastos del grupo hacia tus Finanzas. Los gastos anteriores siguen contando dentro del grupo para las deudas, pero no entran en tus gastos personales.',
    whenToUse: [
      'Pon una fecha si ya venías importando tus extractos del banco hasta cierto día o metiste un ajuste manual cerrando una etapa.',
      'Déjala vacía solo si el grupo empieza desde cero o si nunca habías registrado esos gastos antiguos en tus cuentas.',
    ],
    avoidWhen: [
      'No la dejes vacía si vas a usar "Sincronizar previos" y ya tenías meses antiguos pagados en tus extractos bancarios: los copiarías por duplicado.',
    ],
    example:
      'Importaste gastos de Settle Up desde 2025, pero tus cuentas personales ya estaban cuadradas hasta el 31/10. Fijas fecha de corte 01/11: las deudas totales siguen exactas en el grupo y a tus Finanzas solo pasan los gastos nuevos desde noviembre.',
  },

  sync_backfill: {
    key: 'sync_backfill',
    section: 'Grupos y Settle Up',
    shortLabel: 'Guardar / Previos / Quitar',
    title: 'Guardar vs. Sincronizar previos vs. Quitar de mis Finanzas',
    summary:
      'Guardar aplica la configuración solo para gastos nuevos a partir de ahora. Sincronizar previos rescata gastos antiguos ya guardados en el grupo (respetando la fecha de corte). Quitar de mis Finanzas borra solo de tu cuenta personal lo sincronizado desde este grupo.',
    whenToUse: [
      'Usa "Sincronizar previos" una sola vez si activas el sync en un grupo que ya tenía gastos, o si acabas de mover la fecha de corte más atrás para incluir un mes anterior.',
      'Usa "Quitar de mis Finanzas" si conectaste el grupo a la cuenta equivocada o quieres reiniciar desde otra fecha limpia (el grupo y sus deudas no se borran).',
    ],
    avoidWhen: [
      'En el uso normal del día a día (añadir un gasto o subir un CSV nuevo) no hace falta pulsar "Sincronizar previos": todo entra solo al guardar.',
    ],
    example:
      'Te invitan a un grupo que ya tenía 12 gastos de este mes. Conectas tu cuenta, pulsas Guardar y después Sincronizar previos una única vez para copiar esos 12 gastos a tus Movimientos.',
  },

  settle_debts: {
    key: 'settle_debts',
    section: 'Grupos y Settle Up',
    shortLabel: 'Cómo funciona Saldar',
    title: 'Botón "Saldar" y cruce con tu Bizum o transferencia',
    summary:
      'Saldar liquida la deuda dentro del grupo y la deja a 0,00 €, pero no suma ningún ingreso ni gasto nuevo en tu resumen porque tu consumo real ya entró el día de cada gasto.',
    whenToUse: [
      'Pulsa Saldar en cuanto pagues o recibas el Bizum/transferencia real de liquidación.',
      'Si ese Bizum ya estaba subido desde tu banco (±21 días), el propio diálogo te sugiere conciliarlo; si subes el extracto después (±14 días), la app lo marca como "Salda deuda en grupo" y lo omite para no duplicar.',
    ],
    avoidWhen: [
      'No uses Saldar para apuntar una compra nueva (usa "Añadir gasto").',
      'Si después ves un Bizum de liquidación en tu extracto bancario, no lo importes como Ingreso normal si ya saldaste en el grupo.',
    ],
    example:
      'Pagas 100 € a medias: tus gastos cuentan -50 € y en el grupo te deben +50 €. Al día siguiente te hacen Bizum de 50 € y pulsas Saldar: la deuda queda a 0 €, tus gastos siguen en -50 € y solo pasan esos 50 € de "En Grupos" a "Efectivo en cuentas".',
  },

  csv_settleup_reupload: {
    key: 'csv_settleup_reupload',
    section: 'Grupos y Settle Up',
    shortLabel: 'CSV Settle Up',
    title: 'CSV de Settle Up: ¿Subir encima o Revertir carga?',
    summary:
      'Cada movimiento del CSV tiene una firma única. Si subes un nuevo CSV exportado encima del anterior, la app marca lo existente como "Ya en grupo (se omitirá)" y solo importa los movimientos nuevos.',
    whenToUse: [
      'Sube el CSV encima cuando en Settle Up solo hayas añadido nuevos gastos o pagos desde la última exportación.',
      'Usa "Revertir carga" y vuelve a subir solo si en Settle Up editaste importes/fechas o borraste movimientos pasados.',
    ],
    avoidWhen: [
      'Al revertir y volver a subir desde cero un grupo antiguo, comprueba antes de importar que siga puesta tu fecha en "Solo sincronizar desde fecha".',
    ],
    example:
      'Tu grupo tiene 250 movimientos de un CSV anterior. Exportas Settle Up hoy con 262 filas (12 nuevas): al subirlo encima, la vista previa selecciona automáticamente solo las 12 nuevas.',
  },

  settleup_sync_and_bank_match: {
    key: 'settleup_sync_and_bank_match',
    section: 'Grupos y Settle Up',
    shortLabel: 'Corte y Banco al importar',
    title: 'Fecha de corte y duplicados del banco al importar Settle Up',
    summary:
      'El selector "Solo sincronizar desde fecha" limita qué gastos nuevos pasan también a tus Finanzas personales. Si pagaste un gasto con tu tarjeta y ya subiste ese extracto bancario antes, la casilla de conciliación quita el cargo duplicado del banco dejando solo tu parte del grupo.',
    whenToUse: [
      'Mantén marcada la casilla de conciliar cargos duplicados cuando aparezca una compra exacta ya cargada en tus Movimientos bancarios.',
      'Usa la fecha desde si estás importando un archivo con historial previo a tu fecha de inicio.',
    ],
    avoidWhen: [
      'Si el movimiento bancario detectado coincide en importe pero sabes que corresponde a otra compra distinta, desmarca la casilla antes de confirmar.',
    ],
    example:
      'Ayer subiste en tu extracto bancario -20,00 € de farmacia. Hoy importas el CSV de Settle Up donde ese pago iba a medias (-10,00 € tuyos). Al conciliarlo se elimina el -20,00 € entero y queda solo -10,00 € reales.',
  },

  split_expense_mode: {
    key: 'split_expense_mode',
    section: 'Grupos y Settle Up',
    shortLabel: 'Gasto vs. Saldar',
    title: 'Nuevo gasto vs. Pago de deudas y vínculo con el banco',
    summary:
      'Nuevo gasto reparte un consumo real entre miembros y envía tu parte a tus Finanzas. Pago de deudas registra una transferencia/Bizum entre miembros para poner deudas al día sin sumar gasto nuevo.',
    whenToUse: [
      'Usa "Nuevo gasto" para compras, comidas o facturas. Si el cargo ya lo habías subido desde el banco, selecciona la sugerencia de conciliación en el paso 2 para evitar contarlo dos veces.',
      'Usa "Pago de deudas" solo para devolver o cobrar saldo acumulado pendiente.',
    ],
    avoidWhen: [
      'Nunca registres una devolución de deuda como "Nuevo gasto", porque inflaría tus estadísticas de gastos.',
    ],
    example:
      'Pagas 40 € de cena en tarjeta (20 € cada uno) que ya salió ayer en tu banco. Al guardar el Nuevo gasto marcas "Ya subido en mi banco (-40,00 €)" y tu cuenta se queda con tus -20 € reales.',
  },

  dashboard_liquidity_split: {
    key: 'dashboard_liquidity_split',
    section: 'Resumen y Liquidez',
    shortLabel: 'Liquidez vs. Bancos',
    title: 'Liquidez total vs. Efectivo en cuentas vs. En Grupos',
    summary:
      'Liquidez total reúne todo tu dinero disponible entre tus bancos y el saldo pendiente en grupos. En Grupos muestra cuánto te deben (+) o debes (-). Efectivo en cuentas estima lo que hay realmente en tus bancos (Liquidez total menos En Grupos).',
    whenToUse: [
      'Consulta estas tres tarjetas cuando quieras comprobar si tu banco cuadra mientras hay dinero adelantado o pendiente de cobrar en grupos.',
    ],
    avoidWhen: [
      'Si pagas un gasto de grupo en efectivo o con una tarjeta cuyo extracto aún no has cargado en la app, "Efectivo en cuentas" restará ese adelanto respecto a tus cuentas bancarias sí importadas.',
    ],
    example:
      'Partes con 1.000 € en el banco y pagas con esa tarjeta 60 € a medias (30 € tuyos y +30 € que te deben). En el banco te quedan 940 €, en "En Grupos" pone +30 €, y tu Liquidez total es 970 € (940 € + 30 €).',
  },

  bank_upload_vs_revert: {
    key: 'bank_upload_vs_revert',
    section: 'Movimientos y Bancos',
    shortLabel: 'Subir encima vs. Cargas',
    title: 'Extractos bancarios: ¿Subir encima o Revertir en "Cargas"?',
    summary:
      'Cada movimiento importado de un extracto queda identificado en base de datos. Al subir un extracto más moderno encima, la app marca lo anterior como "Ya importado" e inserta solo las fechas nuevas, respetando todas tus categorías, fijos y ediciones manuales.',
    whenToUse: [
      'Sube siempre encima cuando descargues el extracto actualizado de tu banco.',
      'Usa "Cargas → Revertir carga" únicamente si subiste un archivo en la cuenta equivocada o con un rango erróneo recién importado.',
    ],
    avoidWhen: [
      'No reviertas una carga antigua que ya revisaste y categorizaste solo para añadir días nuevos.',
    ],
    example:
      'El día 15 subiste del 1 al 15 de diciembre y categorizaste dos Bizums a mano. El día 31 descargas todo el mes y lo subes encima: los primeros 15 días se bloquean como "Ya importado" sin pisar tus cambios.',
  },

  tx_types_refund_transfer: {
    key: 'tx_types_refund_transfer',
    section: 'Movimientos y Bancos',
    shortLabel: 'Reajuste vs. Ingreso',
    title: 'Reajuste vs. Ingreso vs. Traspaso interno',
    summary:
      'Ingreso es dinero nuevo que entra a tu economía (nómina, intereses). Reajuste es un dinero devuelto que compensa un gasto previo y resta de tus Gastos netos para no inflar tus ingresos. Traspaso interno es mover dinero entre dos cuentas tuyas incluidas en el mismo perfil (se excluye automáticamente).',
    whenToUse: [
      'Usa Reajuste para devoluciones de tiendas o Bizums que te mandan amigos por algo que adelantaste tú por tu cuenta.',
      'Usa Traspaso interno (automático al subir tus bancos juntos) cuando pasas dinero de tu banco principal a tu cuenta de ahorro o inversión.',
    ],
    avoidWhen: [
      'No clasifiques una devolución de compra o un Bizum de gastos como Ingreso: parecería que ganas más sueldo del real y tu gasto neto saldría inflado.',
    ],
    example:
      'Pagas 20 € de una pista de pádel (-20 € en Ocio) y tus amigos te envían 15 € por Bizum (+15 € como Reajuste en Ocio). Tu gasto neto real en Ocio será 5 € y tus Ingresos mensuales seguirán intactos.',
  },

  bank_csv_badges: {
    key: 'bank_csv_badges',
    section: 'Movimientos y Bancos',
    shortLabel: 'Etiquetas del CSV',
    title: 'Etiquetas del importador: Ya en grupo, No es del grupo, Vincular',
    summary:
      'Al importar extractos, la app detecta compras pagadas en tus grupos sincronizados (±7 días), Bizums de saldar (±14 días) y traspasos entre tus cuentas, desmarcándolos para que no se dupliquen.',
    whenToUse: [
      'Pulsa "No es del grupo" si un pago personal tuyo coincide por fecha e importe con uno del grupo pero es un gasto distinto que sí debe entrar.',
      'Usa "¿Vincular a grupo?" en un Bizum o transferencia si la liquidación tardó más tiempo o tuvo pequeña diferencia de céntimos.',
    ],
    avoidWhen: [
      'Evita pulsar "No es del grupo" si ya sincronizaste ese gasto o esa liquidación en el grupo, porque lo contarías dos veces.',
    ],
    example:
      'Te devuelven 35,00 € por transferencia a los 10 días de liquidar un grupo: el extracto la marca como "Salda deuda en grupo" y la desmarca automáticamente para mantener tu saldo cuadrado.',
  },

  planning_rules_and_initial: {
    key: 'planning_rules_and_initial',
    section: 'Ajustes y Reglas',
    shortLabel: 'Reglas CSV y Saldo inicial',
    title: 'Reglas automáticas CSV vs. Ahorro previo inicial (€)',
    summary:
      'Ahorro previo inicial (€) representa el saldo líquido total que ya tenían tus bancos justo antes de la fecha del primer movimiento guardado en la app. Reglas automáticas CSV sirven para clasificar y renombrar cargos bancarios repetidos cada vez que subas extractos.',
    whenToUse: [
      'Ajusta el Ahorro previo inicial solo una vez al configurar tu cuenta desde el inicio del histórico para que tu Liquidez coincida exactamente con la suma real de tus bancos.',
      'Crea una Regla automática (texto + importe opcional) para Bizums o cargos genéricos que se repiten todos los meses con el mismo concepto.',
    ],
    avoidWhen: [
      'No uses Ahorro previo inicial para compensar un duplicado reciente; revisa primero "Por revisar" o "Cargas".',
    ],
    example:
      'Empiezas a importar el 01/01 pero ese día ya tenías 600,00 € en la cuenta → pones 600,00 € en Ahorro previo inicial. Si pagas cada mes un Bizum de 15,00 € de clases, creas una regla para "BIZUM ENVIADO" con importe 15 → Ocio.',
  },
};

export const ALL_HELP_KEYS: HelpGuideKey[] = Object.keys(
  HELP_TOPICS
) as HelpGuideKey[];
