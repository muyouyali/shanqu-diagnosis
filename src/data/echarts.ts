/**
 * ECharts 按需引入：只注册后台实际用到的图表与组件，
 * 避免整包 1MB+ 进入首屏资源（评审性能清单项）。
 */
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  BarChart, LineChart, PieChart,
  GridComponent, TooltipComponent, LegendComponent,
  CanvasRenderer
])

export type ChartInstance = ReturnType<typeof echarts.init>
export default echarts
