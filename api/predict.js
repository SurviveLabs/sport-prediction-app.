export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const {
      tier = 'major',
      homeName = 'Home',
      awayName = 'Away',
      homeAvgScored,
      awayAvgScored,
      homeAvgConceded,
      awayAvgConceded,
      homeLast5Wins = 3,
      awayLast5Wins = 3,
      customBookieLine = null,
      bookieOdds = null
    } = req.body || {};

    const hScored = parseFloat(homeAvgScored);
    const aScored = parseFloat(awayAvgScored);
    const hConceded = parseFloat(homeAvgConceded);
    const aConceded = parseFloat(awayAvgConceded);

    if ([hScored, aScored, hConceded, aConceded].some(Number.isNaN)) {
      return res.status(400).json({ error: 'Invalid PPG inputs.' });
    }

    const requiredGate = tier === 'lower' ? 60 : 55;
    const minGate = requiredGate / 100;

    // 1. Detect league pace anchor (NBA/NBL ~110 vs FIBA/Euro ~82) & regress 5-game outliers by 25%
    const rawMatchAvg = (hScored + aScored + hConceded + aConceded) / 4;
    const paceAnchor = rawMatchAvg > 98 ? 110.0 : 82.0;
    const regress = (val) => (val * 0.75) + (paceAnchor * 0.25);

    const regHScored = regress(hScored);
    const regAScored = regress(aScored);
    const regHConceded = regress(hConceded);
    const regAConceded = regress(aConceded);

    // 2. Subtle Form Momentum (-2.5% to +2.5%) + Small Home Court Edge (+1.5 pts)
    const hWins = Math.max(0, Math.min(5, parseInt(homeLast5Wins, 10) || 0));
    const aWins = Math.max(0, Math.min(5, parseInt(awayLast5Wins, 10) || 0));
    const homeFormWeight = 1 + (hWins - 2.5) * 0.01;
    const awayFormWeight = 1 + (aWins - 2.5) * 0.01;

    const homeXG = ((regHScored * homeFormWeight) + regAConceded) / 2 + 1.5;
    const awayXG = ((regAScored * awayFormWeight) + regHConceded) / 2;
    const totalXG = homeXG + awayXG;
    const spreadXG = homeXG - awayXG;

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

    const parsedLine = customBookieLine !== null && customBookieLine !== '' && !Number.isNaN(parseFloat(customBookieLine))
      ? parseFloat(customBookieLine)
      : Math.round(totalXG) - 0.5;

    const parsedOdds = bookieOdds !== null && bookieOdds !== '' && !Number.isNaN(parseFloat(bookieOdds)) && parseFloat(bookieOdds) > 1
      ? parseFloat(bookieOdds)
      : null;

    // 3. Realistic Full-Time Distributions (Totals StdDev = 15.0, Spread StdDev = 11.5)
    const underProb = normalCDF(parsedLine, totalXG, 15.0);
    const overProb = 1 - underProb;

    const awayWinProb = normalCDF(0, spreadXG, 11.5);
    const homeWinProb = 1 - awayWinProb;

    const buildMarket = (name, prob, marketType) => {
      const probability = Math.round(prob * 100);
      const fairOdds = prob > 0 ? +(1 / prob).toFixed(2) : 99.0;
      let evPercentage = null;
      let hasPositiveEV = false;

      if (parsedOdds !== null) {
        const ev = ((prob * parsedOdds) - 1) * 100;
        evPercentage = `${ev >= 0 ? '+' : ''}${ev.toFixed(1)}%`;
        hasPositiveEV = ev > 0;
      }

      // Strict Discipline Rule: Must clear Tier Gate, Fair Odds >= 1.50, and +EV (if bookie odds entered)
      const clearsGate = prob >= minGate;
      const clearsFairFloor = fairOdds >= 1.50;
      const isActionablePlay = clearsGate && clearsFairFloor && (parsedOdds === null || hasPositiveEV);

      let tag = 'PASS';
      if (isActionablePlay) {
        tag = marketType === 'MONEYLINE' ? 'TOP PLAY (ML)' : 'VALUE PLAY (TOTAL)';
      } else if (clearsGate && !clearsFairFloor) {
        tag = 'LOW ODDS (<1.50)';
      }

      return {
        name,
        marketType,
        probability,
        fairOdds,
        bookieOdds: parsedOdds,
        evPercentage,
        isActionablePlay,
        tag
      };
    };

    const markets = [
      buildMarket(`${homeName} Win (Moneyline)`, homeWinProb, 'MONEYLINE'),
      buildMarket(`${awayName} Win (Moneyline)`, awayWinProb, 'MONEYLINE'),
      buildMarket(`Over ${parsedLine} Total Points`, overProb, 'TOTAL'),
      buildMarket(`Under ${parsedLine} Total Points`, underProb, 'TOTAL')
    ];

    const actionableCount = markets.filter(m => m.isActionablePlay).length;

    return res.status(200).json({
      version: 'V4.0',
      passedFilter: actionableCount > 0,
      requiredGate,
      expectedScore: {
        home: Math.round(homeXG),
        away: Math.round(awayXG),
        total: +totalXG.toFixed(1)
      },
      markets
    });
  } catch (err) {
    return res.status(500).json({ error: 'Prediction calculation failed.' });
  }
}
