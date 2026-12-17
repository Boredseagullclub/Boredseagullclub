const SHIP24_URL = 'https://api.ship24.com/public/v1/trackers/track';

function parseShip24Tracking(trackingObj) {
  if (!trackingObj) {
    return { valid: false, status: 'UNKNOWN', summary: null, estimatedDelivery: null, delivered: false, deliveredAt: null };
  }
  const shipment = trackingObj.shipment || {};
  const events = Array.isArray(trackingObj.events) ? trackingObj.events : [];
  const latest = events[0] || null;
  const milestone = String(shipment.statusMilestone || latest?.statusMilestone || '').toLowerCase();
  const delivered = milestone === 'delivered';

  return {
    valid: true,
    status: (shipment.statusMilestone || latest?.status || 'IN_TRANSIT').toUpperCase(),
    summary: latest
      ? `${latest.status || ''}${latest.location ? ` — ${latest.location}` : ''}`.trim()
      : (shipment.statusMilestone || 'In Transit'),
    estimatedDelivery: shipment.delivery?.estimatedDeliveryDate || null,
    delivered,
    deliveredAt: delivered && latest?.occurrenceDatetime ? new Date(latest.occurrenceDatetime) : null
  };
}

async function fetchUspsTracking(trackingNumber) {
  const apiKey = process.env.SHIP24_API_KEY;
  if (!apiKey) throw new Error('SHIP24_API_KEY not set in .env');

  const clean = String(trackingNumber).trim();
  const res = await fetch(SHIP24_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({ trackingNumber: clean })
  });

  if (!res.ok) {
    return { valid: false, status: 'UNKNOWN', summary: null, estimatedDelivery: null, delivered: false, deliveredAt: null };
  }

  const data = await res.json();
  const tracking = data?.data?.trackings?.[0] || null;
  return parseShip24Tracking(tracking);
}

module.exports = { fetchUspsTracking, parseShip24Tracking };
