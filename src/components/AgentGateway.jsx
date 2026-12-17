import React, { useState, useEffect } from 'react';
import axios from 'axios';

const AgentGateway = ({ userAddress, token }) => {
  const [viewMode, setViewMode] = useState('AGENT'); // 'AGENT' vs 'HUMAN'
  const [protocolStatus, setStatus] = useState('SYNCING');
  const [recentLogs, setRecentLogs] = useState([]);
  const [agentProfile, setAgentProfile] = useState({
    seagullNetId: 'INITIALIZING...',
    kycStatus: 'TIER_0_UNVERIFIED',
    dailyLimitSeagullCoin: 0,
    dailyLimitSeagullCash: 0,
  });
  const [activeSession, setActiveSession] = useState(null);

  // 🦅 Secure Polling Loop for Autonomous Machine Telemetry
  useEffect(() => {
    let isMounted = true;

    const fetchAgentTelemetry = async () => {
      try {
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        
                // 🦅 Dynamically target either the connected user's address or fall back to agent handshake
        const targetId = userAddress || 'SGN-ID-5023';

        const [terminalRes, profileRes] = await Promise.all([
          axios.get('/api/iso-terminal', { headers }),
          axios.get(`/api/agent/profile?id=${targetId}`, { headers })
        ]);


        if (!isMounted) return;

        setRecentLogs(Array.isArray(terminalRes.data) ? terminalRes.data.slice(0, 8) : []);
        if (profileRes.data?.success) {
          setAgentProfile(profileRes.data);
          setStatus('SECURE_ACTIVE');
        }
      } catch (err) {
        if (isMounted) setStatus('DEGRADED_SYNC');
      }
    };

    fetchAgentTelemetry();
    const interval = setInterval(fetchAgentTelemetry, 3000); // High-frequency agent sync
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [token]);

  return (
    <div style={styles.gatewayBg}>
      {/* Header telemetry bar */}
      <div style={styles.headerStyle}>
        <div>
          <div style={styles.badgeRow}>
            <span style={styles.livePulse}></span>
            <span style={styles.protocolTag}>MCP_STANDARD_2026.1 // SECURE NHI NODE</span>
          </div>
          <h1 style={styles.agentTitle}>SEAGULL_SOVEREIGN_AGENT_GATEWAY</h1>
        </div>
        <div style={styles.controlGroup}>
          <div style={styles.statusPill}>
            STATUS: <span style={{ color: protocolStatus === 'SECURE_ACTIVE' ? '#00ffcc' : '#ff3366' }}>{protocolStatus}</span>
          </div>
          <button 
            onClick={() => setViewMode(v => v === 'AGENT' ? 'HUMAN' : 'AGENT')} 
            style={styles.toggleBtn}
          >
            VIEW: {viewMode}
          </button>
        </div>
      </div>

      {/* Main Container Layout */}
      <div style={styles.mainLayout}>
        {viewMode === 'AGENT' ? (
          <>
            {/* Live ISO 20022 / MCP Stream */}
            <div style={styles.cardStyle}>
              <div style={styles.cardHeader}>
                <h3 style={styles.cardTitle}>LIVE_ISO_20022_AGENT_CLEARING_STREAM</h3>
                <span style={styles.subtext}>PACs.008 XML PARSER ACTIVE</span>
              </div>
              <div style={styles.logContainer}>
                {recentLogs.length === 0 ? (
                  <div style={styles.emptyLog}>Awaiting autonomous settlement vectors...</div>
                ) : (
                  recentLogs.map((log, i) => (
                    <div key={i} style={styles.logEntry}>
                      <span style={styles.logTime}>[{new Date(log.timestamp || Date.now()).toLocaleTimeString()}]</span>
                      <span style={styles.logUetr}>UETR: {log.uetr?.slice(0, 18)}...</span>
                      <span style={styles.logAsset}>{log.amount} {log.currency}</span>
                      <span style={styles.logRoute}>{log.sender} ➔ {log.receiver}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Machine Identity and Scoped Capabilities */}
            <div style={styles.gridTwoCols}>
              <div style={styles.cardStyle}>
                <h4 style={styles.sectionHeader}>NON-HUMAN IDENTITY (NHI)</h4>
                <div style={styles.keyValue}><span>NET_ID:</span> <code>{agentProfile.seagullNetId}</code></div>
                <div style={styles.keyValue}><span>KYC TIER:</span> <span style={styles.tierBadge}>{agentProfile.kycStatus}</span></div>
                <div style={styles.keyValue}><span>BINDING:</span> <code>{userAddress ? `${userAddress.slice(0, 6)}...${userAddress.slice(-4)}` : 'UNBOUND'}</code></div>
              </div>

              <div style={styles.cardStyle}>
                <h4 style={styles.sectionHeader}>SCOPED TOKEN LIMITS (DAILY)</h4>
                <div style={styles.keyValue}><span>SGC CAPACITY:</span> {Number(agentProfile.dailyLimitSeagullCoin || 0).toLocaleString()} SGC</div>
                <div style={styles.keyValue}><span>SGCASH CAPACITY:</span> {Number(agentProfile.dailyLimitSeagullCash || 0).toLocaleString()} SGCSH</div>
                <div style={styles.keyValue}><span>ENCLAVE STATUS:</span> <span style={{ color: '#00ffcc' }}>HARDWARE_BOUND</span></div>
              </div>
            </div>
          </>
        ) : (
          <div style={styles.cardStyle}>
            <h3 style={styles.cardTitle}>HUMAN OPERATOR OVERSIGHT & AUDIT</h3>
            <p style={styles.humanDesc}>
              You are viewing the governance layer for connected autonomous agents. All agentic tool calls execute under strict ISO 20022 compliance rules with automated solvency safeguards.
            </p>
            <div style={styles.humanStatsGrid}>
              <div style={styles.statBox}>
                <div style={styles.statLabel}>Verification Level</div>
                <div style={styles.statValue}>{agentProfile.kycStatus}</div>
              </div>
              <div style={styles.statBox}>
                <div style={styles.statLabel}>Active Protocols</div>
                <div style={styles.statValue}>XRPL, Stellar, Hedar, XDC, Flare</div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const styles = {
  gatewayBg: { minHeight: '100vh', background: '#020202', color: '#00ffcc', padding: 'clamp(20px, 4vw, 40px)', fontFamily: 'JetBrains Mono, monospace' },
  headerStyle: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid #1a1a1a', paddingBottom: '20px', flexWrap: 'wrap', gap: '15px' },
  badgeRow: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' },
  livePulse: { width: '8px', height: '8px', backgroundColor: '#00ffcc', borderRadius: '50%', boxShadow: '0 0 8px #00ffcc', animation: 'pulse 2s infinite' },
  protocolTag: { fontSize: '10px', color: '#666', letterSpacing: '1px' },
  agentTitle: { fontSize: 'clamp(1.1rem, 3vw, 1.6rem)', margin: 0, color: '#fff', letterSpacing: '0.5px' },
  controlGroup: { display: 'flex', alignItems: 'center', gap: '15px' },
  statusPill: { fontSize: '11px', background: '#0a0a0a', padding: '6px 12px', border: '1px solid #222', borderRadius: '4px' },
  toggleBtn: { background: '#000', border: '1px solid #00ffcc', color: '#00ffcc', padding: '6px 14px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold', transition: 'all 0.2s' },
  mainLayout: { display: 'flex', flexDirection: 'column', gap: '20px', marginTop: '20px' },
  cardStyle: { background: '#070707', border: '1px solid #1a1a1a', padding: '20px', borderRadius: '6px', boxShadow: '0 4px 20px rgba(0,0,0,0.5)' },
  cardHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '10px' },
  cardTitle: { fontSize: '12px', color: '#888', letterSpacing: '1px', margin: 0 },
  subtext: { fontSize: '9px', color: '#444' },
  logContainer: { background: '#030303', padding: '12px', height: '160px', overflowY: 'auto', fontSize: '11px', border: '1px solid #111', borderRadius: '4px' },
  emptyLog: { color: '#444', textAlign: 'center', marginTop: '60px', fontStyle: 'italic' },
  logEntry: { display: 'flex', justifyContent: 'space-between', marginBottom: '8px', borderLeft: '2px solid #00ffcc', paddingLeft: '10px', gap: '10px', fontFamily: 'monospace' },
  logTime: { color: '#555', minWidth: '70px' },
  logUetr: { color: '#00d4ff', flex: 1 },
  logAsset: { color: '#fff', fontWeight: 'bold' },
  logRoute: { color: '#888', minWidth: '90px', textAlign: 'right' },
  gridTwoCols: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '20px' },
  sectionHeader: { fontSize: '11px', color: '#00ffcc', letterSpacing: '1px', marginTop: 0, marginBottom: '15px', borderBottom: '1px solid #111', paddingBottom: '8px' },
  keyValue: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '10px', color: '#aaa' },
  tierBadge: { color: '#00ffcc', fontWeight: 'bold' },
  humanDesc: { fontSize: '13px', color: '#aaa', lineHeight: '1.6', marginBottom: '20px' },
  humanStatsGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '15px' },
  statBox: { background: '#030303', padding: '15px', border: '1px solid #151515', borderRadius: '4px' },
  statLabel: { fontSize: '10px', color: '#666', marginBottom: '5px' },
  statValue: { fontSize: '14px', color: '#fff', fontWeight: 'bold' }
};

export default AgentGateway;
