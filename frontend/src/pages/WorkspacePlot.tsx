import { useRef, useState, type ComponentProps } from 'react'
import factory from 'react-plotly.js/factory'
import Plotly from 'plotly.js-cartesian-dist-min'

const createPlotlyComponent = (factory as typeof factory & { default?: typeof factory }).default ?? factory
const Plot = createPlotlyComponent(Plotly) as typeof import('react-plotly.js').default

export type WorkspaceFigure = { data: unknown[]; layout: Record<string, unknown> }

export async function renderChartImage(figure: WorkspaceFigure) {
  const image = await Plotly.toImage({
    data: figure.data,
    layout: { ...figure.layout, paper_bgcolor: '#ffffff', plot_bgcolor: '#ffffff', font: {color: '#172033'} },
  }, { format: 'png', width: 900, height: 510 })
  return image.slice(image.indexOf(',') + 1)
}

export default function WorkspacePlot(props: ComponentProps<typeof Plot>) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  return <div className="nexus-chart-view">
    <button type="button" className="nexus-utility" onClick={() => {
      dialog.current?.showModal()
      setOpen(true)
    }}>Expand chart</button>
    <Plot {...props} />
    <dialog ref={dialog} onClose={() => setOpen(false)} className="nexus-chart-dialog" aria-label="Expanded chart">
      <form method="dialog"><button className="nexus-utility" autoFocus>Close chart</button></form>
      {open && <Plot {...props} divId={undefined} useResizeHandler
        style={{ width: '100%', height: 'min(70dvh, 42rem)' }}
        onClick={props.onClick ? (event) => { dialog.current?.close(); props.onClick?.(event) } : undefined} />}
    </dialog>
  </div>
}
