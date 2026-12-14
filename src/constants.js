'use strict';
// Positions in order of seniority. The strictness multiplier for deductions rises with the position.
const POSITIONS = ['Visitor', 'Bhakta', 'Aspiring devotee', 'Shraddhavan', 'Bhakta-vriksha member', 'Initiated devotee'];
const MULTIPLIERS = [0.25, 0.5, 0.75, 1, 1.25, 1.5];
const STRICTNESS_LABELS = ['Very low', 'Low', 'Moderate', 'Standard', 'High', 'Highest'];
module.exports = { POSITIONS, MULTIPLIERS, STRICTNESS_LABELS };
