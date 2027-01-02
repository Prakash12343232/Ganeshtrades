'use strict';

const { ALLOWED_SEGMENTS } = require('./safetyGuard');

const SEGMENT_DEFINITIONS = Object.freeze({
  retail: {
    key: 'retail',
    label: 'Retail Customers',
    shortLabel: 'Retail',
    code: 'A',
    count: 20,
    mappedCustomerType: 'public',
    description: 'Small grocery purchases, price-sensitive comparisons, 250g/500g/1kg packs, quick checkout.',
    ageGroups: ['20-29', '25-34', '30-44', '40-55'],
    budgetRange: [250, 1800],
    products: ['Toor Dal', 'Basmati Rice', 'Sugar', 'Wheat Flour (Atta)', 'Sunflower Oil', 'Poha', 'Chana Dal', 'Tea Powder', 'Mustard Oil', 'Besan'],
    quantities: ['250g', '500g', '1kg'],
    objectives: [
      'Buy daily cooking essentials at the lowest per-kg rate',
      'Compare 250g and 500g pack prices before quick checkout',
      'Restock weekly dry groceries under a tight budget',
      'Check if loose dal and sugar are available in small weights'
    ],
    motivations: [
      'Transparent weight-based pricing without hidden fees',
      'Fast mobile checkout for urgent kitchen restock',
      'Trustworthy local Pune kirana supplier quality'
    ],
    objectionPool: [
      'Delivery charges or free-delivery threshold not shown next to product price',
      'Unclear whether 250g loose packs carry any surcharge over 1kg rate',
      'Minimum order quantity details could be clearer on product cards',
      'Login requirement before seeing final checkout summary adds friction',
      'Limited visibility of brand comparisons for staples'
    ],
    deliveryExpectations: ['Same-day delivery within 2 hours', 'Clear free delivery radius info', 'Evening doorstep delivery'],
    expectedExperiences: ['Simple 2-tap weight selection', 'Clear total price update when switching 250g/500g/1kg', 'Low friction mobile cart']
  },
  hotel: {
    key: 'hotel',
    label: 'Hotel Owners',
    shortLabel: 'Hotels',
    code: 'B',
    count: 20,
    mappedCustomerType: 'hotel',
    description: 'Bulk grocery purchases, wholesale pricing, repeat orders, large quantities, delivery reliability.',
    ageGroups: ['28-40', '35-50', '42-58'],
    budgetRange: [8000, 45000],
    products: ['Basmati Rice', 'Refined Sunflower Oil', 'Toor Dal', 'Wheat Flour (Atta)', 'Maida', 'Sugar', 'Cooking Oil', 'Chana Dal', 'Whole Spices', 'Ghee'],
    quantities: ['5kg', '10kg', '25kg', '50kg'],
    objectives: [
      'Source weekly bulk rice, oil, and dal at verified wholesale rates',
      'Verify stock availability for large hotel kitchen orders',
      'Place reliable repeat orders with predictable morning delivery',
      'Confirm Khata credit availability and invoice clarity'
    ],
    motivations: [
      'Consistent wholesale pricing margin over retail MRP',
      'Guaranteed on-time delivery before peak lunch prep',
      'Clear Khata credit ledger and GST/bill tracking'
    ],
    objectionPool: [
      'Wholesale price display in cart may not reflect hotel tier for fixed-pack items',
      'No self-serve 1-click reorder summary visible before login',
      'Bulk stock limits and lead times need clearer upfront indicators',
      'No explicit 60-day overdue policy text (site uses manual Khata lock instead)',
      'Scheduled morning delivery slots need stronger visibility on product pages'
    ],
    deliveryExpectations: ['Early morning 7–9 AM slot', 'Reliable bulk delivery within Pune radius', 'Scheduled repeat delivery guarantee'],
    expectedExperiences: ['Consistent wholesale rates from catalog to checkout', 'Fast stock confirmation for 25kg+ lots', 'Clear credit/Khata lock status']
  },
  pg: {
    key: 'pg',
    label: 'PG Customers',
    shortLabel: 'PG / Hostel',
    code: 'C',
    count: 20,
    mappedCustomerType: 'pg_hostel',
    description: 'Monthly grocery requirements, budget-conscious buying, repeated purchases, multi-item quantities, convenience.',
    ageGroups: ['21-29', '25-38', '32-48'],
    budgetRange: [3500, 22000],
    products: ['Sona Masoori Rice', 'Toor Dal', 'Wheat Flour (Atta)', 'Poha', 'Sugar', 'Cooking Oil', 'Tea Powder', 'Moong Dal', 'Sooji/Rava', 'Salt'],
    quantities: ['2kg', '5kg', '10kg', '15kg'],
    objectives: [
      'Plan monthly mess ration order under fixed per-student budget',
      'Check PG/Hostel wholesale pricing across staple items',
      'Bundle 8–12 recurring monthly groceries in one convenient order',
      'Confirm scheduled delivery inside the Pune service radius'
    ],
    motivations: [
      'Lower per-plate food cost through pg_hostel wholesale tier',
      'Convenient monthly doorstep drop for heavy bags',
      'Clear credit/Khata settlement rules for mess owners'
    ],
    objectionPool: [
      'Fixed-pack cart price preview can differ from server-applied pg_hostel wholesale price',
      'Monthly bulk budget estimator or saved ration list not readily obvious',
      'Delivery radius check requires entering coordinates or address at checkout',
      'Credit lock reason and payment alternatives (UPI/Cash) should be previewed clearly',
      'Out-of-stock substitution guidance is missing on unavailable items'
    ],
    deliveryExpectations: ['Scheduled monthly delivery slot', 'Zero surprise delivery fees inside free zone', 'Reliable doorstep drop for heavy sacks'],
    expectedExperiences: ['Transparent wholesale tier rate on every SKU', 'Easy multi-item mobile cart editing', 'Clear invoice total before confirming']
  },
  family: {
    key: 'family',
    label: 'Family Customers',
    shortLabel: 'Families',
    code: 'D',
    count: 20,
    mappedCustomerType: 'public',
    description: 'Monthly household grocery shopping, product quality, brand preferences, discounts, easy ordering.',
    ageGroups: ['26-35', '32-45', '40-56', '50-65'],
    budgetRange: [1800, 7500],
    products: ['Basmati Rice', 'Wheat Flour (Atta)', 'Toor Dal', 'Moong Dal', 'Cold-Pressed Oil', 'Ghee', 'Sugar', 'Tea Powder', 'Dry Fruits', 'Spices'],
    quantities: ['500g', '1kg', '2kg', '5kg'],
    objectives: [
      'Order clean, trusted monthly groceries for a family of four',
      'Compare known brands and check ratings/quality notes',
      'Find value packs and transparent per-kg pricing',
      'Reorder household pantry staples with minimal steps'
    ],
    motivations: [
      'Clean product photos, trusted brands, and fresh stock assurance',
      'Convenient scheduled weekend/evening delivery',
      'Clear UPI/Cash on Delivery options with no hidden charges'
    ],
    objectionPool: [
      'Product origin, shelf-life, or quality badges are minimal on catalog cards',
      'Limited discount/savings callouts compared to MRP for household bundles',
      'Category filtering on mobile requires several taps to browse quickly',
      'Delivery ETA and free-delivery distance (5 km default) need clearer homepage visibility',
      'Missing star-rating summaries or household reviews on some items'
    ],
    deliveryExpectations: ['Predictable same-day or weekend slot', 'Careful packaging for oil and grains', 'Friendly doorstep confirmation'],
    expectedExperiences: ['High-trust homepage explaining Ganesh Trades story', 'Sharp product images and clear weights', 'Simple UPI/COD checkout clarity']
  },
  wholesale: {
    key: 'wholesale',
    label: 'Wholesale Buyers',
    shortLabel: 'Wholesale',
    code: 'E',
    count: 20,
    mappedCustomerType: 'hotel',
    description: 'Large quantities, price comparison, inventory availability, bulk requirements, supplier reliability.',
    ageGroups: ['30-42', '38-52', '45-62'],
    budgetRange: [15000, 120000],
    products: ['Basmati Rice', 'Sona Masoori Rice', 'Toor Dal', 'Chana Dal', 'Refined Oil', 'Sugar', 'Wheat Flour (Atta)', 'Maida', 'Besan', 'Whole Spices'],
    quantities: ['10kg', '25kg', '50kg', '100kg'],
    objectives: [
      'Compare wholesale per-kg margins against local APMC market rates',
      'Confirm sufficient inventory depth for high-volume dispatch',
      'Assess supplier reliability, GST billing, and delivery radius',
      'Identify fast-moving staples with stable wholesale stock'
    ],
    motivations: [
      'Volume unit-price advantage and reliable stock continuity',
      'Fast dispatch and accurate weight verification',
      'Clear credit/settlement workflow with audited records'
    ],
    objectionPool: [
      'No distinct wholesale/VIP customerType tier exists beyond hotel/pg_hostel in User schema',
      'Exact bulk stock ceiling is capped per order (100 kg loose max) without inquiry cue',
      'Wholesale pricing is exposed on public catalog API responses (competitive margin note)',
      'Volume slab discounts (e.g., 50kg+ tier) are not visibly configured',
      'Lack of supplier SLA / dispatch lead-time badge for large institutional orders'
    ],
    deliveryExpectations: ['Confirmed bulk dispatch window', 'Reliable Pune trade-corridor delivery', 'Consistent stock fulfillment rate'],
    expectedExperiences: ['Accurate live stock counts before cart build', 'Fast table/grid comparison across staples', 'Clear wholesale invoice & payment terms']
  }
});

const FIRST_NAMES_M = [
  'Aarav', 'Rohan', 'Vikram', 'Amit', 'Prashant', 'Suresh', 'Nikhil', 'Rajesh', 'Kiran', 'Deepak',
  'Siddharth', 'Mahesh', 'Akash', 'Manoj', 'Santosh', 'Ganesh', 'Harish', 'Vivek', 'Anil', 'Pradeep',
  'Sachin', 'Tushar', 'Yash', 'Omkar', 'Ashish', 'Dinesh', 'Gaurav', 'Hemant', 'Kunal', 'Nitin',
  'Pankaj', 'Ramesh', 'Sameer', 'Tejas', 'Varun', 'Yogesh', 'Abhishek', 'Bhushan', 'Chetan', 'Devendra',
  'Girish', 'Jitendra', 'Milind', 'Naresh', 'Shrikant', 'Umesh', 'Vinod', 'Shubham', 'Ajay', 'Ravindra'
];

const FIRST_NAMES_F = [
  'Priya', 'Sneha', 'Anjali', 'Kavita', 'Pooja', 'Meera', 'Sunita', 'Neha', 'Swati', 'Archana',
  'Rekha', 'Shruti', 'Manisha', 'Deepali', 'Pallavi', 'Ritu', 'Asha', 'Komal', 'Seema', 'Shilpa',
  'Vaishali', 'Mrunal', 'Rupali', 'Sonali', 'Vidya', 'Nandini', 'Rashmi', 'Bhavna', 'Gauri', 'Madhuri',
  'Neelam', 'Pragati', 'Smita', 'Tanvi', 'Varsha', 'Shweta', 'Sonal', 'Chitra', 'Lata', 'Padma',
  'Savita', 'Kalyani', 'Rohini', 'Aditi', 'Nisha', 'Sapna', 'Hema', 'Jyoti', 'Usha', 'Vandana'
];

const LAST_NAMES = [
  'Patil', 'Deshmukh', 'Kulkarni', 'Joshi', 'Shinde', 'More', 'Pawar', 'Jadhav', 'Kale', 'Gaikwad',
  'Gokhale', 'Sawant', 'Bhosale', 'Chavan', 'Kadam', 'Naik', 'Rao', 'Sharma', 'Verma', 'Gupta',
  'Agarwal', 'Mehta', 'Shah', 'Iyer', 'Nair', 'Menon', 'Reddy', 'Choudhary', 'Mishra', 'Tiwari',
  'Bansal', 'Jain', 'Soni', 'Thakur', 'Mane', 'Salunkhe', 'Dighe', 'Phadke', 'Apte', 'Bhatt'
];

const PUNE_LOCALITIES = [
  { name: 'Kharadi', distanceKm: 1.8, inRadius: true },
  { name: 'Viman Nagar', distanceKm: 3.2, inRadius: true },
  { name: 'Wadgaon Sheri', distanceKm: 2.1, inRadius: true },
  { name: 'Chandan Nagar', distanceKm: 1.2, inRadius: true },
  { name: 'Kalyani Nagar', distanceKm: 4.4, inRadius: true },
  { name: 'Hadapsar', distanceKm: 5.9, inRadius: true },
  { name: 'Wagholi', distanceKm: 6.4, inRadius: true },
  { name: 'Koregaon Park', distanceKm: 6.8, inRadius: true },
  { name: 'Magarpatta', distanceKm: 5.3, inRadius: true },
  { name: 'Mundhwa', distanceKm: 3.9, inRadius: true },
  { name: 'Yerwada', distanceKm: 5.1, inRadius: true },
  { name: 'Lohegaon', distanceKm: 7.5, inRadius: true },
  { name: 'Camp', distanceKm: 8.7, inRadius: true },
  { name: 'Shivajinagar', distanceKm: 11.4, inRadius: true },
  { name: 'Kothrud', distanceKm: 16.8, inRadius: false },
  { name: 'Hinjewadi', distanceKm: 23.5, inRadius: false }
];

const EXPERIENCE_LEVELS = ['first_time', 'occasional', 'regular', 'power_buyer'];
const SENSITIVITY_LEVELS = ['very_high', 'high', 'medium', 'low'];
const PATIENCE_LEVELS = ['low', 'medium', 'high'];

function hashSeed(seed) {
  const str = String(seed ?? 'ganesh-trades-2026');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createPrng(seed) {
  let state = hashSeed(seed) || 1;
  return function next() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

function pickUnique(rand, arr, count) {
  const pool = [...arr];
  const result = [];
  const target = Math.min(count, pool.length);
  while (result.length < target) {
    const idx = Math.floor(rand() * pool.length);
    result.push(pool.splice(idx, 1)[0]);
  }
  return result;
}

function allocateSegmentCounts(total, segments) {
  const validSegments = (Array.isArray(segments) && segments.length > 0)
    ? segments.filter(s => ALLOWED_SEGMENTS.includes(s))
    : [...ALLOWED_SEGMENTS];

  if (validSegments.length === 0) {
    throw new Error('At least one valid customer segment is required.');
  }

  const base = Math.floor(total / validSegments.length);
  let remainder = total % validSegments.length;
  const allocation = {};
  for (const seg of validSegments) {
    allocation[seg] = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
  }
  return allocation;
}

function generatePersonas(options = {}) {
  const seed = String(options.seed ?? 'ganesh-trades-2026');
  const limit = Math.max(1, Math.min(100, Number.parseInt(String(options.limit ?? 100), 10) || 100));
  const segments = options.segments || ALLOWED_SEGMENTS;
  const rand = createPrng(seed);
  const allocation = allocateSegmentCounts(limit, segments);

  const usedNames = new Set();
  const personas = [];
  let seq = 1;

  for (const segKey of Object.keys(allocation)) {
    const def = SEGMENT_DEFINITIONS[segKey];
    const count = allocation[segKey];

    for (let i = 0; i < count; i += 1) {
      let fullName = '';
      let attempt = 0;
      while (!fullName || usedNames.has(fullName)) {
        const useFemale = (seq + attempt) % 2 === 0;
        const firstPool = useFemale ? FIRST_NAMES_F : FIRST_NAMES_M;
        const first = firstPool[Math.floor(rand() * firstPool.length)];
        const last = LAST_NAMES[Math.floor(rand() * LAST_NAMES.length)];
        fullName = attempt > 15 ? `${first} ${last} ${seq}` : `${first} ${last}`;
        attempt += 1;
      }
      usedNames.add(fullName);

      const [minBudget, maxBudget] = def.budgetRange;
      const budget = Math.round((minBudget + rand() * (maxBudget - minBudget)) / 50) * 50;
      const customerId = `GRAHAK-${String(seq).padStart(3, '0')}`;
      const locality = i === count - 1 && count >= 5 && rand() < 0.65
        ? pick(rand, PUNE_LOCALITIES.filter(l => !l.inRadius))
        : pick(rand, PUNE_LOCALITIES.filter(l => l.inRadius));

      const priceSensitivity = (segKey === 'retail' || segKey === 'wholesale' || segKey === 'pg')
        ? pick(rand, ['very_high', 'high', 'high', 'medium'])
        : pick(rand, SENSITIVITY_LEVELS);

      const experienceLevel = (segKey === 'hotel' || segKey === 'wholesale')
        ? pick(rand, ['regular', 'power_buyer', 'occasional'])
        : pick(rand, EXPERIENCE_LEVELS);

      const patienceLevel = (segKey === 'retail' || segKey === 'hotel')
        ? pick(rand, ['low', 'medium', 'medium', 'high'])
        : pick(rand, PATIENCE_LEVELS);

      const deviceType = (segKey === 'wholesale' || segKey === 'hotel')
        ? (rand() < 0.55 ? 'mobile' : 'desktop')
        : (rand() < 0.78 ? 'mobile' : 'desktop');

      personas.push({
        customerId,
        name: fullName,
        isSimulated: true,
        realAccountCreated: false,
        seed,
        ageGroup: pick(rand, def.ageGroups),
        segment: def.key,
        segmentLabel: def.label,
        segmentCode: def.code,
        mappedCustomerType: def.mappedCustomerType,
        budget,
        shoppingObjective: pick(rand, def.objectives),
        preferredProducts: pickUnique(rand, def.products, 3),
        quantityPreferences: pickUnique(rand, def.quantities, Math.min(2, def.quantities.length)),
        priceSensitivity,
        experienceLevel,
        patienceLevel,
        deviceType,
        locality: locality.name,
        distanceFromShopKm: locality.distanceKm,
        withinDefaultRadius: locality.inRadius,
        deliveryExpectations: pick(rand, def.deliveryExpectations),
        purchaseMotivation: pick(rand, def.motivations),
        purchaseObjections: pickUnique(rand, def.objectionPool, 2),
        expectedExperience: pick(rand, def.expectedExperiences),
        purchaseDecision: 'pending',
        abandonmentReason: null,
        notes: segKey === 'wholesale'
          ? 'Simulated wholesale buyer mapped to hotel customerType (no dedicated wholesale/VIP tier in User schema).'
          : ''
      });

      seq += 1;
    }
  }

  return personas;
}

function getSegmentSummary(personas = []) {
  const counts = {};
  for (const seg of ALLOWED_SEGMENTS) {
    counts[seg] = {
      key: seg,
      label: SEGMENT_DEFINITIONS[seg].label,
      code: SEGMENT_DEFINITIONS[seg].code,
      mappedCustomerType: SEGMENT_DEFINITIONS[seg].mappedCustomerType,
      count: 0,
      avgBudget: 0,
      mobileCount: 0,
      desktopCount: 0
    };
  }
  const budgetSums = {};
  for (const p of personas) {
    const entry = counts[p.segment];
    if (!entry) continue;
    entry.count += 1;
    budgetSums[p.segment] = (budgetSums[p.segment] || 0) + (p.budget || 0);
    if (p.deviceType === 'mobile') entry.mobileCount += 1;
    else entry.desktopCount += 1;
  }
  for (const seg of ALLOWED_SEGMENTS) {
    counts[seg].avgBudget = counts[seg].count > 0
      ? Math.round(budgetSums[seg] / counts[seg].count)
      : 0;
  }
  return Object.values(counts);
}

module.exports = {
  SEGMENT_DEFINITIONS,
  hashSeed,
  createPrng,
  allocateSegmentCounts,
  generatePersonas,
  getSegmentSummary
};
