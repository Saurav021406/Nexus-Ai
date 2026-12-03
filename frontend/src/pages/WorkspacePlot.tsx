import factory from 'react-plotly.js/factory'
import Plotly from 'plotly.js-cartesian-dist-min'

const createPlotlyComponent = (factory as typeof factory & { default?: typeof factory }).default ?? factory
const Plot = createPlotlyComponent(Plotly) as typeof import('react-plotly.js').default

export default Plot
