/** Recharts is large: these charts load in their own chunk, only on the admin overview. */
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { euro } from "./AdminShared";

export type AdminChartPoint = {
  key: string;
  label: string;
  requestCount: number;
  requestedValueEur: number;
  confirmedRequestValueEur: number;
};
export default function AdminReportingCharts({
  daily,
  monthly,
}: {
  daily: AdminChartPoint[];
  monthly: AdminChartPoint[];
}) {
  const tooltip = (value: number | string, name: string) => [
    name === "Заявки" ? value : euro(Number(value)),
    name,
  ];
  return (
    <section
      className="admin-chart-section"
      aria-labelledby="admin-chart-title"
    >
      <div className="admin-panel-head">
        <div>
          <p className="admin-kicker">ИНТЕРАКТИВЕН ПРЕГЛЕД</p>
          <h2 id="admin-chart-title">Динамика на заявките</h2>
          <p className="admin-report-caption">
            Посочете период от графиката за точна стойност. „Стойност на заявки“
            изключва отменените записи и не е отчетен приход.
          </p>
        </div>
      </div>
      <div className="admin-chart-grid">
        <article className="admin-chart-card">
          <div>
            <h3>Заявки по дни</h3>
            <p>Последни 14 календарни дни</p>
          </div>
          <div
            className="admin-chart-canvas"
            aria-label="Стълбовидна графика за броя заявки по дни"
          >
            <ResponsiveContainer width="100%" height={270}>
              <BarChart
                data={daily}
                margin={{ top: 14, right: 10, left: -18, bottom: 0 }}
              >
                <CartesianGrid vertical={false} stroke="#e2e6df" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  cursor={{ fill: "rgba(215,25,32,.06)" }}
                  formatter={tooltip}
                  labelFormatter={label => `Дата: ${label}`}
                />
                <Bar
                  dataKey="requestCount"
                  name="Заявки"
                  fill="#d71920"
                  radius={[2, 2, 0, 0]}
                  maxBarSize={28}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </article>
        <article className="admin-chart-card">
          <div>
            <h3>Стойност на заявки по месеци</h3>
            <p>Последни 12 календарни месеца</p>
          </div>
          <div
            className="admin-chart-canvas"
            aria-label="Линейна графика за стойността на заявки по месеци"
          >
            <ResponsiveContainer width="100%" height={270}>
              <LineChart
                data={monthly}
                margin={{ top: 14, right: 10, left: 8, bottom: 0 }}
              >
                <CartesianGrid vertical={false} stroke="#e2e6df" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={value => `${value}€`}
                  width={38}
                />
                <Tooltip
                  formatter={tooltip}
                  labelFormatter={label => `Период: ${label}`}
                />
                <Legend
                  wrapperStyle={{ fontFamily: "Manrope", fontSize: "11px" }}
                />
                <Line
                  type="monotone"
                  dataKey="requestedValueEur"
                  name="Стойност на заявки"
                  stroke="#d71920"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: "#d71920" }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  type="monotone"
                  dataKey="confirmedRequestValueEur"
                  name="Потвърдени заявки"
                  stroke="#347b59"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: "#347b59" }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </article>
      </div>
    </section>
  );
}
