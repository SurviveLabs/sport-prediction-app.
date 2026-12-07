export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    homeTeam = 'Home Team',
    awayTeam = 'Away Team',
    homeScored,
    homeConceded,
    awayScored,
    awayConceded,
    homeWins = 3,
    awayWins = 3,
    bookieLine,
    bookieOdds,
    league = 'NBA'
  } = req.body;

  // 1. Validate inputs
  const hScored = parseFloat(homeScored);
  const hConceded = parseFloat(homeConceded);
  const aScored = parseFloat(awayScored);
  const aConceded = parseFloat(awayConceded);

  if ([hScored, hConceded, aScored, aConceded].some(isNaN)) {
    return res.status(400).json({ error: 'Please enter valid PPG averages for both teams.' });
  }

  // 2. League Tier Gate (Major = 55%, Lower = 60%)
  const majorLeagues = ['NBA', 'EUROLEAGUE', 'EUROCUP', 'NBL'];
  const normalizedLeague = String(league).trim().toUpperCase();
  const isMajor = majorLeagues.some(l => normalizedLeague.includes(l));
  const minGate = isMajor ? 0.55 : 0.60;

  // 3. Form Momentum Weight (Last 5 Wins: 0 to 5 -> -3.6% to +3.6%)
  const hWins = Math.min(5, Math.max(0, parseInt(homeWins, 10) || 0));
  const aWins = Math.min(5, Math.max(0, parseInt(awayWins, 10) || 0));
  const homeFormWeight = 1 + (hWins - 2.5) * 0.0144;
  const awayFormWeight = 1 + (aWins - 2.5) * 0.0144;

  // 4. V3.5 Calibrated Expected Scores:
  // - 55% Offense / 45% Opponent Defense (prevents fast teams from being dragged down)
  // - +2.5 per team (+5.0 total) pace & late-game fouling/OT buffer
  const paceBuffer = 2.5;
  const homeXG = (hScored * homeFormWeight * 0.55) + (aConceded * 0.45) + paceBuffer;
  const awayXG = (aScored * awayFormWeight * 0.55) + (hConceded * 0.45) + paceBuffer;

  const totalXG = homeXG + awayXG;
  const spreadXG = homeXG - awayXG;

  // Normal CDF helper
  function normalCDF(x, mean, stdDev) {
    const z = (x - mean) / (stdDev * Math.SQRT2);
    const t = 1 / (1 + 0.3275911 * Math.abs(z));
    const a1 = 0.254829592;
    const a2 = -0.284496736;
    const a3 = 1.421413741;
    const a4 = -1.453152027;
    const a5 = 1.061405429;
    const erf = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-z * z);
    return 0.5 * (1 + (z >= 0 ? erf : -erf));
  }

  // Standard deviations calibrated for full-time basketball totals & spreads
  const totalStdDev = 13.5;
  const spreadStdDev = 11.5;

  // 5. Full-Time Total Market (Over / Under)
  const line = parseFloat(bookieLine);
  const odds = parseFloat(bookieOdds);
  const activeLine = !isNaN(line) && line > 0 ? line : Math.round(totalXG) - 0.5;

  const underProb = normalCDF(activeLine, totalXG, totalStdDev);
  const overProb = 1 - underProb;

  const overFair = overProb > 0 ? +(1 / overProb).toFixed(2) : 99.0;
  const underFair = underProb > 0 ? +(1 / underProb).toFixed(2) : 99.0;

  const overEV = !isNaN(odds) && odds > 1 ? +((overProb * odds - 1) * 100).toFixed(1) : null;
  const underEV = !isNaN(odds) && odds > 1 ? +((underProb * odds - 1) * 100).toFixed(1) : null;

  // 6. Full-Time Moneyline Market (Home / Away Win)
  const awayWinProb = normalCDF(0, spreadXG, spreadStdDev);
  const homeWinProb = 1 - awayWinProb;

  const homeFair = homeWinProb > 0 ? +(1 / homeWinProb).toFixed(2) : 99.0;
  const awayFair = awayWinProb > 0 ? +(1 / awayWinProb).toFixed(2) : 99.0;

  // 7. 1st-Half Reference Estimates (48.5% of Full-Time)
  const halfXG = totalXG * 0.485;
  const halfLine = +(Math.round(halfXG) - 0.5).toFixed(1);
  const halfUnderProb = normalCDF(halfLine, halfXG, 9.2);
  const halfOverProb = 1 - halfUnderProb;

  // 8. Qualification Check (Full-Time Markets Only)
  const bestTotalProb = Math.max(overProb, underProb);
  const bestMLProb = Math.max(homeWinProb, awayWinProb);
  const qualified = bestTotalProb >= minGate || bestMLProb >= minGate;

  return res.status(200).json({
    version: 'V3.5',
    qualified,
    gatePercent: Math.round(minGate * 100),
    expectedScore: {
      homeTeam,
      awayTeam,
      home: Math.round(homeXG),
      away: Math.round(awayXG),
      total: +(totalXG).toFixed(1)
    },
    markets: {
      fullTimeTotal: {
        line: activeLine,
        overProb: Math.round(overProb * 100),
        overFair,
        overEV,
        underProb: Math.round(underProb * 100),
        underFair,
        underEV
      },
      firstHalfTotal: {
        line: halfLine,
        overProb: Math.round(halfOverProb * 100),
        overFair: +(1 / halfOverProb).toFixed(2),
        underProb: Math.round(halfUnderProb * 100),
        underFair: +(1 / halfUnderProb).toFixed(2)
      },
      moneyline: {
        homeProb: Math.round(homeWinProb * 100),
        homeFair,
        awayProb: Math.round(awayWinProb * 100),
        awayFair
      }
    }
  });
}
