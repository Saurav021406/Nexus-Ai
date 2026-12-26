import PublicPage from './PublicPage'

const sales = [
  { month: 'January', revenue: 62000 },
  { month: 'February', revenue: 71000 },
  { month: 'March', revenue: 88000 },
]
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const [firstMonth, , lastMonth] = sales
const change = lastMonth.revenue - firstMonth.revenue

export default function ExampleAnalysis() {
  return (
    <PublicPage title="Example sales analysis">
      <p>See how Nexus AI answers a question about three months of sample sales.</p>
      <section className="nexus-surface space-y-4 p-5" aria-labelledby="example-revenue">
        <h2 id="example-revenue" className="text-base font-semibold text-white">Monthly revenue</h2>
        <ul className="space-y-3">
          {sales.map(({ month, revenue }) => (
            <li key={month} className="space-y-1">
              <div className="flex justify-between gap-3"><span>{month}</span><span>{currency.format(revenue)}</span></div>
              <div aria-hidden="true" className="h-3 overflow-hidden rounded-full bg-slate-800">
                <div className="h-full rounded-full bg-emerald-400" style={{ width: `${revenue / 100000 * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-2" aria-labelledby="example-question">
        <h2 id="example-question" className="text-base font-semibold text-white">How did revenue change from January to March?</h2>
        <p>Revenue rose by <strong>{currency.format(change)}</strong>, from {currency.format(firstMonth.revenue)} in January
          to {currency.format(lastMonth.revenue)} in March. March had the highest revenue of the three months.</p>
      </section>
      <a href="/" className="nexus-primary inline-flex">Back to sign in</a>
    </PublicPage>
  )
}
