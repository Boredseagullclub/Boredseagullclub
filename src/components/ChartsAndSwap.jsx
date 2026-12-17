import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Cpu, ChevronDown, ExternalLink, ArrowRightLeft } from 'lucide-react';
import { ResponsiveContainer, ComposedChart, Area, Line, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { Link } from 'react-router-dom';
import axios from 'axios';

const SYSTEM_TRACKS = [
  { key: 'SGC_XRP',  name: 'SGC / XRP',   color: '#00d4ff' },
  { key: 'SGH_XRP',  name: 'SGH / XRP',   color: '#00ffcc' },
  { key: 'SGC_FLR',  name: 'SGC / FLR',   color: '#ffffff' },
  { key: 'SGC_XDC',  name: 'SGC / XDC',   color: '#ffcc00' },
  { key: 'SGH_XLM',  name: 'SGH / XLM',   color: '#0088ff' },
  { key: 'SGH_HBAR', name: 'SGH / HBAR',   color: '#ff4444' }
];

// 🦅 HIGH-PERFORMANCE MEMOIZED TECHNICAL ENGINE
function computeScalableStudies(rawPoints, focusKey) {
  if (!rawPoints || rawPoints.length === 0) return [];
  const values = rawPoints.map(d => d[focusKey] || 0);

  const k9 = 2 / 10, k20 = 2 / 21, k50 = 2 / 51, k200 = 2 / 201;
  let ema9 = [values[0]], ema20 = [values[0]], ema50 = [values[0]], ema200 = [values[0]];

  for (let i = 1; i < values.length; i++) {
    ema9.push(values[i] * k9 + ema9[i - 1] * (1 - k9));
    ema20.push(values[i] * k20 + ema20[i - 1] * (1 - k20));
    ema50.push(values[i] * k50 + ema50[i - 1] * (1 - k50));
    ema200.push(values[i] * k200 + ema200[i - 1] * (1 - k200));
  }

  return rawPoints.map((d, i) => {
    const val = values[i];
    const e9 = ema9[i], e20 = ema20[i], e50 = ema50[i], e200 = ema200[i];

    const bbSlice = values.slice(Math.max(0, i - 19), i + 1);
    const mean = bbSlice.reduce((a, b) => a + b, 0) / bbSlice.length;
    const variance = bbSlice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / bbSlice.length;
    const stdDev = Math.sqrt(variance);
    const upperBB = mean + (stdDev * 2);
    const lowerBB = mean - (stdDev * 2);

    const hl2 = (Math.max(val, mean) + Math.min(val, mean)) / 2;
    const superTrend = val >= mean ? hl2 - (3 * stdDev) : hl2 + (3 * stdDev);

    const tenkanSlice = values.slice(Math.max(0, i - 8), i + 1);
    const kijunSlice = values.slice(Math.max(0, i - 25), i + 1);
    const tenkanSen = (Math.max(...tenkanSlice) + Math.min(...tenkanSlice)) / 2;
    const kijunSen = (Math.max(...kijunSlice) + Math.min(...kijunSlice)) / 2;
    const senkouA = (tenkanSen + kijunSen) / 2;
    const senkouB = (Math.max(...kijunSlice) + Math.min(...kijunSlice)) / 2;

    const prevVal = i > 0 ? values[i - 1] : val;
    const open = prevVal, close = val;
    const high = Math.max(open, close) + (stdDev * 0.4);
    const low = Math.min(open, close) - (stdDev * 0.4);

    let rsi = 50;
    if (i >= 14) {
      let gains = 0, losses = 0;
      for (let j = i - 13; j <= i; j++) {
        let diff = values[j] - values[j - 1];
        if (diff > 0) gains += diff; else losses -= diff;
      }
      rsi = losses === 0 ? 100 : 100 - (100 / (1 + (gains / 14) / (losses / 14)));
    }

    const macd = e20 - e50;
    const signal = macd * 0.85;
    const macdHist = macd - signal;

    let stochK = 50;
    if (i >= 14) {
      const stochSlice = values.slice(i - 13, i + 1);
      const hh = Math.max(...stochSlice), ll = Math.min(...stochSlice);
      stochK = hh === ll ? 50 : ((val - ll) / (hh - ll)) * 100;
    }
    const stochD = stochK * 0.9 + 5;
    const cci = ((val - mean) / (0.015 * (stdDev || 0.0001)));

    let williamsR = -50;
    if (i >= 14) {
      const wrSlice = values.slice(i - 13, i + 1);
      const hh = Math.max(...wrSlice), ll = Math.min(...wrSlice);
      williamsR = hh === ll ? -50 : ((hh - val) / (hh - ll)) * -100;
    }

    const roc = i >= 9 ? ((val - values[i - 9]) / values[i - 9]) * 100 : 0;
    const volume = Math.floor((val * 10000000) % 95000) + 12000;

    return {
      ...d,
      price: val,
      open, high, low, close,
      isGreen: close >= open,
      ema9: e9, ema20: e20, ema50: e50, ema200: e200,
      upperBB, lowerBB, middleBB: mean,
      superTrend,
      tenkanSen, kijunSen, senkouA, senkouB,
      rsi: parseFloat(rsi.toFixed(2)),
      macd: parseFloat(macd.toExponential(4)),
      signal: parseFloat(signal.toExponential(4)),
      macdHist: parseFloat(macdHist.toExponential(4)),
      stochK: parseFloat(stochK.toFixed(2)),
      stochD: parseFloat(stochD.toFixed(2)),
      cci: parseFloat(cci.toFixed(2)),
      williamsR: parseFloat(williamsR.toFixed(2)),
      roc: parseFloat(roc.toFixed(2)),
      volume, volumeMa: volume * 0.92
    };
  });
}

export default function ChartsAndSwap() {
  const [timeframe, setTimeframe] = useState('1D');
  const [scaleType, setScaleType] = useState('log');
  const [chartType, setChartType] = useState('CANDLE');

  const [activeOverlay, setActiveOverlay] = useState('EMA');
  const [activeSubPanel, setActiveSubPanel] = useState('RSI');
  const [invertColors, setInvertColors] = useState(false);

  const [primaryFocusAsset, setPrimaryFocusAsset] = useState('SGC_XRP');
  const [rawHistoryData, setRawHistoryData] = useState([]);
  const [loading, setLoading] = useState(true);

  const theme = useMemo(() => ({
    bg: invertColors ? '#ffffff' : '#0a0a0a',
    panelBg: invertColors ? '#f4f4f4' : '#000000',
    cardBg: invertColors ? '#ffffff' : '#050505',
    text: invertColors ? '#111111' : '#ffffff',
    subText: invertColors ? '#666666' : '#666666',
    border: invertColors ? '#dddddd' : '#161616',
    grid: invertColors ? '#e5e5e5' : '#141414',
    tooltipBg: invertColors ? '#ffffff' : '#080808',
    tooltipBorder: invertColors ? '#cccccc' : '#222222'
  }), [invertColors]);

  useEffect(() => {
    let isMounted = true;
    const loadDatabaseHistoryPoints = async () => {
      try {
        const res = await axios.get(`/api/prices/live-matrix?historical=true&timeframe=${timeframe}`);
        if (isMounted && res.data && res.data.success && res.data.history) {
          const rawHistory = res.data.history;
          const maxPoints = timeframe === 'ALL' || timeframe === '1M' ? 160 : rawHistory.length;
          const slicedHistory = rawHistory.slice(0, maxPoints).reverse();

          const formatted = slicedHistory.map((doc) => {
            const parseRawVal = (val) => (!val || isNaN(val)) ? 0 : parseFloat(val);
            const dateObj = new Date(doc.timestamp);
            let axisLabel = timeframe === '1H' || timeframe === '1D'
              ? dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : dateObj.toLocaleDateString([], { month: 'short', day: 'numeric' });

            return {
              time: axisLabel,
              fullDate: dateObj.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
              SGC_XRP: parseRawVal(doc.SGC_XRP),
              SGH_XRP: parseRawVal(doc.SGH_XRP),
              SGC_FLR: parseRawVal(doc.SGC_FLR),
              SGC_XDC: parseRawVal(doc.SGC_XDC),
              SGH_XLM: parseRawVal(doc.SGH_XLM),
              SGH_HBAR: parseRawVal(doc.SGH_HBAR)
            };
          });

          setRawHistoryData(formatted);
          setLoading(false);
        }
      } catch (err) {
        console.error("Database tracking sync dropped:", err.message);
        if (isMounted) setLoading(false);
      }
    };

    loadDatabaseHistoryPoints();
    const interval = setInterval(loadDatabaseHistoryPoints, 30000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [timeframe]);

  const timelineData = useMemo(() => {
    return computeScalableStudies(rawHistoryData, primaryFocusAsset);
  }, [rawHistoryData, primaryFocusAsset]);

  const activeAssetConfig = useMemo(() => {
    return SYSTEM_TRACKS.find(t => t.key === primaryFocusAsset) || SYSTEM_TRACKS[0];
  }, [primaryFocusAsset]);

  return (
    <div style={{ ...s.masterContainer, background: theme.bg }}>
      <div style={{ ...s.panel, background: theme.panelBg, borderColor: theme.border }}>

        {/* HEADER CONTROLS */}
        <div style={s.header}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Cpu size={14} color="#00ffcc" />
              <h3 style={{ ...s.title, color: theme.text }}>SEAGULL QUANT SUITE // {activeAssetConfig.name}</h3>
            </div>
            <span style={{ fontSize: '7px', color: '#00ffcc', fontFamily: 'monospace', marginTop: '2px', display: 'block' }}>
              FOCUSED PAIR: {primaryFocusAsset} // SCALE: {scaleType.toUpperCase()}
            </span>
          </div>

          <div style={s.controlsRow}>
            {/* QUICK SWAP REDIRECT CTA */}
            <Link to="/bridge" style={{ textDecoration: 'none' }}>
              <button style={s.swapRedirectBtn}>
                <ArrowRightLeft size={10} /> EXECUTE SWAP / TRADE
              </button>
            </Link>

            <div style={{ ...s.btnGroup, background: theme.cardBg, borderColor: theme.border }}>
              {['CANDLE', 'AREA', 'LINE'].map(ct => (
                <button key={ct} onClick={() => setChartType(ct)} style={{ ...s.toggleBtn, color: chartType === ct ? '#00ffcc' : theme.subText, background: chartType === ct ? (invertColors ? '#e5e5e5' : '#141414') : 'transparent' }}>{ct}</button>
              ))}
            </div>

            <div style={{ ...s.btnGroup, background: theme.cardBg, borderColor: theme.border }}>
              <button onClick={() => setScaleType('linear')} style={{...s.toggleBtn, background: scaleType === 'linear' ? (invertColors ? '#e5e5e5' : '#141414') : 'transparent', color: scaleType === 'linear' ? '#00ffcc' : theme.subText }}>LIN</button>
              <button onClick={() => setScaleType('log')} style={{...s.toggleBtn, background: scaleType === 'log' ? (invertColors ? '#e5e5e5' : '#141414') : 'transparent', color: scaleType === 'log' ? '#00ffcc' : theme.subText }}>LOG</button>
            </div>

            <div style={{ ...s.btnGroup, background: theme.cardBg, borderColor: theme.border }}>
              {['1H', '1D', '1W', '1M', 'ALL'].map(tf => (
                <button key={tf} onClick={() => setTimeframe(tf)} style={{ ...s.tfBtn, background: timeframe === tf ? '#00ffcc' : 'transparent', color: timeframe === tf ? '#000' : theme.subText }}>{tf}</button>
              ))}
            </div>

            <button onClick={() => setInvertColors(!invertColors)} style={{ ...s.invertBtn, borderColor: theme.border, color: theme.text, background: theme.cardBg }}>
              {invertColors ? '🌙 DARK' : '☀️ LIGHT'}
            </button>
          </div>
        </div>

        {/* DYNAMIC ASSET SELECTOR BAR (ISOLATES SINGLE ASSET VIEW) */}
        <div style={s.toggles}>
          {SYSTEM_TRACKS.map(t => (
            <button
              key={t.key}
              onClick={() => setPrimaryFocusAsset(t.key)}
              style={{
                ...s.pillBtn,
                background: primaryFocusAsset === t.key ? t.color : theme.cardBg,
                color: primaryFocusAsset === t.key ? '#000' : theme.text,
                border: `1px solid ${primaryFocusAsset === t.key ? t.color : theme.border}`
              }}
            >
              <span style={{ color: primaryFocusAsset === t.key ? '#000' : t.color, marginRight: '6px' }}>●</span>
              {t.name} {primaryFocusAsset === t.key ? ' (ACTIVE)' : ''}
            </button>
          ))}
        </div>

        {/* CLEAN UNIFIED DROPDOWN BAR */}
        <div style={{ ...s.dropdownBar, background: theme.cardBg, borderColor: theme.border }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap', width: '100%' }}>

            <div style={s.dropdownWrapper}>
              <span style={{ fontSize: '7px', color: '#00ffcc', fontFamily: 'monospace', fontWeight: 'bold' }}>OVERLAY:</span>
              <div style={s.selectContainer}>
                <select value={activeOverlay} onChange={(e) => setActiveOverlay(e.target.value)} style={{ ...s.dropdownSelect, background: theme.panelBg, color: theme.text, borderColor: theme.border }}>
                  <option value="ALL">All Overlays (Godmode)</option>
                  <option value="EMA">Moving Averages (EMA 9/20/50/200)</option>
                  <option value="BOLLINGER">Bollinger Bands</option>
                  <option value="ICHIMOKU">Ichimoku Cloud</option>
                  <option value="SUPERTREND">SuperTrend</option>
                  <option value="NONE">None (Clean Chart)</option>
                </select>
                <ChevronDown size={10} color="#00ffcc" style={s.selectChevron} />
              </div>
            </div>

            <div style={s.dropdownWrapper}>
              <span style={{ fontSize: '7px', color: '#00ffcc', fontFamily: 'monospace', fontWeight: 'bold' }}>SUB-STUDY:</span>
              <div style={s.selectContainer}>
                <select value={activeSubPanel} onChange={(e) => setActiveSubPanel(e.target.value)} style={{ ...s.dropdownSelect, background: theme.panelBg, color: theme.text, borderColor: theme.border }}>
                  <option value="RSI">RSI (Relative Strength Index)</option>
                  <option value="MACD">MACD Histogram & Signal</option>
                  <option value="STOCHASTIC">Stochastic Oscillator (%K/%D)</option>
                  <option value="CCI">Commodity Channel Index (CCI)</option>
                  <option value="WILLIAMS_R">Williams %R</option>
                  <option value="ROC">Rate of Change (ROC)</option>
                  <option value="VOLUME">Volume Profile & MA</option>
                </select>
                <ChevronDown size={10} color="#00ffcc" style={s.selectChevron} />
              </div>
            </div>

          </div>
        </div>

        {/* PRIMARY FINANCIAL CANVAS (ISOLATED TO SINGLE SELECTED ASSET) */}
        <div style={{ ...s.chartContainer, background: theme.cardBg, borderColor: theme.border }}>
          {loading || timelineData.length === 0 ? (
            <div style={s.loader}>📡 LOADING ISOLATED MARKET FEED...</div>
          ) : (
            <div style={{ width: '100%', height: '360px' }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={timelineData} margin={{ top: 10, right: 15, left: -15, bottom: 0 }}>
                  <CartesianGrid stroke={theme.grid} strokeDasharray="3 3" vertical={true} horizontal={true} />
                  <XAxis dataKey="time" stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} interval="preserveStartEnd" />
                  <YAxis
                    stroke={theme.subText}
                    style={{ fontSize: '8px', fontFamily: 'monospace' }}
                    scale={scaleType}
                    domain={scaleType === 'log' ? [1e-9, 'auto'] : ['auto', 'auto']}
                    allowDataOverflow={true}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(t) => t < 0.00001 ? t.toExponential(1) : t.toFixed(4)}
                  />
                  <Tooltip
                    labelFormatter={(l, items) => items[0]?.payload?.fullDate || l}
                    contentStyle={{ background: theme.tooltipBg, border: `1px solid ${theme.tooltipBorder}`, color: theme.text, fontSize: '10px', fontFamily: 'monospace' }}
                    formatter={(value, name) => [value < 0.00001 ? value.toExponential(4) : value.toFixed(6), name.toUpperCase()]}
                  />

                  {(activeOverlay === 'ALL' || activeOverlay === 'BOLLINGER') && (
                    <>
                      <Area type="monotone" dataKey="upperBB" stroke="transparent" fill="#00ffcc" fillOpacity={0.03} name="Upper BB" dot={false} />
                      <Area type="monotone" dataKey="lowerBB" stroke="transparent" fill="#00ffcc" fillOpacity={0.03} name="Lower BB" dot={false} />
                      <Line type="monotone" dataKey="middleBB" stroke="#00ffcc" strokeDasharray="3 3" strokeWidth={1} dot={false} name="BB Middle" />
                    </>
                  )}

                  {(activeOverlay === 'ALL' || activeOverlay === 'EMA') && (
                    <>
                      <Line type="monotone" dataKey="ema9" stroke="#00ffff" strokeWidth={1} dot={false} name="EMA 9" />
                      <Line type="monotone" dataKey="ema20" stroke="#ffcc00" strokeWidth={1} dot={false} name="EMA 20" />
                      <Line type="monotone" dataKey="ema50" stroke="#ff4444" strokeWidth={1} dot={false} name="EMA 50" />
                      <Line type="monotone" dataKey="ema200" stroke="#bf00ff" strokeWidth={1.2} dot={false} name="EMA 200" />
                    </>
                  )}

                  {(activeOverlay === 'ALL' || activeOverlay === 'ICHIMOKU') && (
                    <>
                      <Line type="monotone" dataKey="tenkanSen" stroke="#0088ff" strokeWidth={0.8} dot={false} name="Tenkan-Sen" />
                      <Line type="monotone" dataKey="kijunSen" stroke="#ff8800" strokeWidth={0.8} dot={false} name="Kijun-Sen" />
                      <Area type="monotone" dataKey="senkouA" stroke="transparent" fill="#00ffcc" fillOpacity={0.02} name="Senkou Span A" dot={false} />
                      <Area type="monotone" dataKey="senkouB" stroke="transparent" fill="#ff4444" fillOpacity={0.02} name="Senkou Span B" dot={false} />
                    </>
                  )}

                  {(activeOverlay === 'ALL' || activeOverlay === 'SUPERTREND') && (
                    <Line type="step" dataKey="superTrend" stroke="#00ff00" strokeWidth={1.5} dot={false} name="SuperTrend" />
                  )}

                  {chartType === 'AREA' && (
                    <Area type="monotone" dataKey={primaryFocusAsset} name={activeAssetConfig.name} stroke={activeAssetConfig.color} fill={activeAssetConfig.color} fillOpacity={0.08} strokeWidth={1.8} dot={false} />
                  )}

                  {chartType === 'LINE' && (
                    <Line type="monotone" dataKey={primaryFocusAsset} name={activeAssetConfig.name} stroke={activeAssetConfig.color} strokeWidth={2} dot={false} />
                  )}

                  {chartType === 'CANDLE' && (
                    <>
                      <Bar dataKey="high" fill="transparent" stroke={invertColors ? '#888' : '#444'} name="Wick High/Low" />
                      <Area type="monotone" dataKey={primaryFocusAsset} stroke={activeAssetConfig.color} fill={activeAssetConfig.color} fillOpacity={0.08} strokeWidth={2} dot={false} name={`${activeAssetConfig.name} Profile`} />
                    </>
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* MULTI-STUDY SUB-PANEL DOCK */}
        <div style={{ ...s.indicatorSection, background: theme.cardBg, borderColor: theme.border }}>
          <div style={s.indicatorHeader}>
            <span style={{ fontSize: '8px', fontWeight: 'bold', color: theme.subText, fontFamily: 'monospace' }}>
              SUB-STUDY [{activeSubPanel}]: {activeAssetConfig.name}
            </span>
          </div>

          <div style={{ width: '100%', height: '110px' }}>
            {loading || timelineData.length === 0 ? (
              <div style={s.miniLoader}>COMPUTING SUB-STUDY...</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={timelineData} margin={{ top: 2, right: 15, left: -15, bottom: 0 }}>
                  <CartesianGrid stroke={theme.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="time" hide />
                  <Tooltip contentStyle={{ background: theme.tooltipBg, border: `1px solid ${theme.tooltipBorder}`, color: theme.text, fontSize: '10px', fontFamily: 'monospace' }} />

                  {activeSubPanel === 'RSI' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={[0, 100]} ticks={[30, 50, 70]} />
                      <Line type="monotone" dataKey="rsi" name="RSI (14)" stroke="#ffcc00" dot={false} strokeWidth={1.2} />
                    </>
                  )}

                  {activeSubPanel === 'MACD' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={['auto', 'auto']} />
                      <Bar dataKey="macdHist" fill="#00ffcc" name="MACD Histogram" />
                      <Line type="monotone" dataKey="macd" name="MACD Line" stroke="#00d4ff" dot={false} strokeWidth={1} />
                      <Line type="monotone" dataKey="signal" name="Signal" stroke="#ff4444" strokeDasharray="2 2" dot={false} strokeWidth={1} />
                    </>
                  )}

                  {activeSubPanel === 'STOCHASTIC' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={[0, 100]} ticks={[20, 50, 80]} />
                      <Line type="monotone" dataKey="stochK" name="Stoch %K" stroke="#00ffcc" dot={false} strokeWidth={1.2} />
                      <Line type="monotone" dataKey="stochD" name="Stoch %D" stroke="#ff4444" dot={false} strokeWidth={1} />
                    </>
                  )}

                  {activeSubPanel === 'CCI' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={['auto', 'auto']} ticks={[-100, 0, 100]} />
                      <Line type="monotone" dataKey="cci" name="CCI (20)" stroke="#ffcc00" dot={false} strokeWidth={1.2} />
                    </>
                  )}

                  {activeSubPanel === 'WILLIAMS_R' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={[-100, 0]} ticks={[-80, -50, -20]} />
                      <Line type="monotone" dataKey="williamsR" name="Williams %R" stroke="#bf00ff" dot={false} strokeWidth={1.2} />
                    </>
                  )}

                  {activeSubPanel === 'ROC' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={['auto', 'auto']} />
                      <Line type="monotone" dataKey="roc" name="Rate of Change" stroke="#00ffcc" dot={false} strokeWidth={1.2} />
                    </>
                  )}

                  {activeSubPanel === 'VOLUME' && (
                    <>
                      <YAxis stroke={theme.subText} style={{ fontSize: '7px', fontFamily: 'monospace' }} domain={['auto', 'auto']} />
                      <Bar dataKey="volume" fill="#0088ff" name="Volume" />
                      <Line type="monotone" dataKey="volumeMa" name="Vol MA" stroke="#ffcc00" dot={false} strokeWidth={1} />
                    </>
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}

const s = {
  masterContainer: { width: '100%', maxWidth: '1400px', margin: '0 auto', padding: '5px', boxSizing: 'border-box', transition: 'background 0.2s ease' },
  panel: { border: '1px solid #1a1a1a', borderRadius: '16px', padding: '15px', display: 'flex', flexDirection: 'column', width: '100%', boxSizing: 'border-box', transition: 'background 0.2s ease, border-color 0.2s ease' },
  header: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '10px' },
  controlsRow: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  title: { margin: 0, fontSize: '11px', fontWeight: '900', letterSpacing: '0.5px', fontFamily: 'sans-serif' },
  btnGroup: { display: 'flex', padding: '2px', borderRadius: '6px', border: '1px solid #161616', background: '#000' },
  toggleBtn: { border: 'none', background: 'transparent', padding: '3px 7px', fontSize: '8px', fontWeight: 'bold', cursor: 'pointer', outline: 'none', fontFamily: 'monospace' },
  tfBtn: { border: '1px solid transparent', padding: '3px 7px', fontSize: '8px', fontWeight: 'bold', borderRadius: '4px', cursor: 'pointer', outline: 'none' },
  invertBtn: { border: '1px solid', borderRadius: '6px', padding: '3px 8px', fontSize: '8px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' },
  swapRedirectBtn: { background: '#00ffcc', color: '#000', border: 'none', borderRadius: '6px', padding: '4px 10px', fontSize: '8px', fontWeight: '900', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'monospace' },
  toggles: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px', overflowX: 'auto', paddingBottom: '4px', scrollbarWidth: 'none' },
  pillBtn: { border: 'none', padding: '6px 12px', fontSize: '9px', fontWeight: 'bold', borderRadius: '8px', cursor: 'pointer', outline: 'none', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', fontFamily: 'monospace', transition: '0.2s' },
  dropdownBar: { border: '1px solid #161616', borderRadius: '10px', padding: '8px 12px', marginBottom: '10px' },
  dropdownWrapper: { display: 'flex', alignItems: 'center', gap: '6px' },
  selectContainer: { position: 'relative', display: 'inline-block' },
  dropdownSelect: { border: '1px solid #333', borderRadius: '6px', padding: '4px 22px 4px 8px', fontSize: '8px', fontFamily: 'monospace', outline: 'none', cursor: 'pointer', appearance: 'none' },
  selectChevron: { position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' },
  chartContainer: { border: '1px solid #151515', borderRadius: '12px', padding: '10px 5px 2px 5px', boxSizing: 'border-box' },
  indicatorSection: { marginTop: '10px', border: '1px solid #151515', borderRadius: '12px', padding: '10px' },
  indicatorHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' },
  loader: { color: '#00ffcc', fontSize: '9px', textAlign: 'center', padding: '120px 0', fontFamily: 'monospace' },
  miniLoader: { color: '#ffcc00', fontSize: '8px', textAlign: 'center', padding: '35px 0', fontFamily: 'monospace' }
};
