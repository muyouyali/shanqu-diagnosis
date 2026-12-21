/**
 * ECharts 按需引入：只注册后台实际用到的图表与组件，
 * 避免整包 1MB+ 进入首屏资源（评审性能清单项）。
 */
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart, MapChart, EffectScatterChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent, LegendScrollComponent, GeoComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  BarChart, LineChart, PieChart, MapChart, EffectScatterChart,
  GridComponent, TooltipComponent, LegendComponent, LegendScrollComponent, GeoComponent,
  CanvasRenderer
])

export type ChartInstance = ReturnType<typeof echarts.init>
export default echarts
