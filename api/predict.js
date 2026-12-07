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

    const hWins = Math.max(0, Math.min(5, parseInt(homeLast5Wins, 10) || 0));
    const aWins = Math.max(0, Math.min(5, parseInt(awayLast5Wins, 10) || 0));
    const homeFormWeight = 1 + (hWins - 2.5) * 0.0144;
    const awayFormWeight = 1 + (aWins - 2.5) * 0.0144;

    // V3.5 Calibrated Expected Scores (55/45 split + 2.5 pace/late-game buffer)
    const paceBuffer = 2.5;
    const homeXG = (hScored * homeFormWeight * 0.55) + (aConceded * 0.45) + paceBuffer;
    const awayXG = (aScored * awayFormWeight * 0.55) + (hConceded * 0.45) + paceBuffer;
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

    const underProb = normalCDF(parsedLine, totalXG, 13.5);
    const overProb = 1 - underProb;

    const awayWinProb = normalCDF(0, spreadXG, 11.5);
    const homeWinProb = 1 - awayWinProb;

    const halfXG = totalXG * 0.485;
    const halfLine = +(Math.round(halfXG) - 0.5).toFixed(1);
    const halfUnderProb = normalCDF(halfLine, halfXG, 9.2);
    const halfOverProb = 1 - halfUnderProb;

    const formatMarket = (name, prob) => {
      const probability = Math.round(prob * 100);
      const fairOdds = prob > 0 ? +(1 / prob).toFixed(2) : 99.0;
      let evPercentage = null;
      let isValueBet = false;

      if (parsedOdds !== null) {
        const ev = ((prob * parsedOdds) - 1) * 100;
        evPercentage = `${ev >= 0 ? '+' : ''}${ev.toFixed(1)}%`;
        isValueBet = ev > 0;
      }

      return {
        name,
        probability,
        fairOdds,
        bookieOdds: parsedOdds,
        evPercentage,
        isValueBet
      };
    };

    const markets = [
      formatMarket(`Over ${parsedLine} Total Points`, overProb),
      formatMarket(`Under ${parsedLine} Total Points`, underProb),
      formatMarket(`1st Half Over ${halfLine} Points`, halfOverProb),
      formatMarket(`1st Half Under ${halfLine} Points`, halfUnderProb),
      formatMarket(`${homeName} Win (Moneyline)`, homeWinProb),
      formatMarket(`${awayName} Win (Moneyline)`, awayWinProb)
    ];

    const maxProb = Math.max(overProb, underProb, homeWinProb, awayWinProb);
    const passedFilter = maxProb >= minGate;

    return res.status(200).json({
      passedFilter,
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
