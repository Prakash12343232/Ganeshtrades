/**
 * /api/staff — Admin/Manager staff management
 * All routes require admin or manager authorization.
 * Managers cannot grant admin role; only admins can.
 */
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const StaffProfile = require('../models/StaffProfile');
const DeliveryPartner = require('../models/DeliveryPartner');
const { protect, authorize } = require('../middleware/auth');
const { createAuditLog } = require('../utils/auditLogger');
const { parsePagination, normalizeMobile, parseObjectId, parseEnum, parseDateValue } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');

const STAFF_CATEGORIES = ['shop', 'delivery', 'hybrid'];
const ENGAGEMENT_TYPES = ['internal', 'external'];

// All staff routes require authentication and admin or manager role
router.use(protect, authorize('admin', 'manager'));

// ─────────────────────────────────────────────────────────────────────────────
// STAFF PROFILES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/staff
 * Create a new staff User + StaffProfile.
 * Managers cannot create admin-role accounts.
 */
router.post('/', async (req, res) => {
  try {
    const {
      name, mobile, email, password,
      category, engagementType, partnerOrgId,
      employeeId, designation, joiningDate, notes
    } = req.body;

    // Security: managers cannot create admin accounts
    if (req.user.role === 'manager') {
      // Managers can only create staff
    }

    const rawMobile = typeof mobile === 'string' ? mobile.trim() : '';
    const normMobile = rawMobile ? normalizeMobile(rawMobile) : null;
    const normEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!name || !password) {
      return res.status(400).json({ success: false, message: 'Name and password are required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
    }
    if (!rawMobile) {
      return res.status(400).json({ success: false, message: 'Mobile number is required so the staff member can sign in' });
    }
    if (!normMobile) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit Indian mobile number' });
    }

    // Check for duplicate mobile/email (normalized, so +91/0 prefixes match)
    const orQuery = [{ mobile: normMobile }];
    if (normEmail) orQuery.push({ email: normEmail });
    const existing = await User.findOne({ $or: orQuery });
    if (existing) {
      const conflict = existing.mobile === normMobile ? 'mobile number' : 'email';
      return res.status(400).json({
        success: false,
        message: `This ${conflict} is already registered (${existing.role} account). Please use a different ${conflict} for staff.`
      });
    }

    // External workers must be attached to an active partner organisation;
    // otherwise they could appear in the worker portal without a traceable
    // business owner.
    if (engagementType === 'external' && !partnerOrgId) {
      return res.status(400).json({ success: false, message: 'External staff must be assigned to a delivery partner' });
    }
    let validatedPartnerOrgId = null;
    if (engagementType === 'external' && partnerOrgId) {
      validatedPartnerOrgId = parseObjectId(partnerOrgId, 'partnerOrgId');
      const partner = await DeliveryPartner.findById(validatedPartnerOrgId);
      if (!partner || !partner.isActive) {
        return res.status(400).json({ success: false, message: 'Delivery partner not found or inactive' });
      }
    }

    // Create User with role=staff
    // The User pre-save hook will hash the password automatically
    const userDoc = {
      name: name.trim(),
      role: 'staff',
      isActive: true,
      authProvider: 'local',
      password,
      mobile: normMobile
    };
    if (normEmail) userDoc.email = normEmail;

    const user = new User(userDoc);
    await user.save();


    // Create StaffProfile. If this fails, remove the orphaned user so the
    // mobile number can be reused and login never points at a profile-less staff.
    let profile;
    try {
      profile = await StaffProfile.create({
        user: user._id,
        category: category ? parseEnum(category, STAFF_CATEGORIES, 'category') : 'delivery',
        engagementType: engagementType ? parseEnum(engagementType, ENGAGEMENT_TYPES, 'engagementType') : 'internal',
        partnerOrg: validatedPartnerOrgId,
        employeeId,
        designation,
        joiningDate: joiningDate ? parseDateValue(joiningDate, 'joiningDate') : undefined,
        notes,
        createdBy: req.user._id
      });
    } catch (profileError) {
      await User.findByIdAndDelete(user._id).catch(() => {});
      throw profileError;
    }

    await createAuditLog(req.user._id, 'staff_create', 'staff_profile', profile._id, { userId: user._id, category, engagementType }, req);

    res.status(201).json({
      success: true,
      data: {
        user: { _id: user._id, name: user.name, mobile: user.mobile, email: user.email, role: user.role, isActive: user.isActive },
        profile
      }
    });
  } catch (error) {
    console.error('❌ staff POST error:', error);
    if (error?.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'This mobile number or email is already registered. Please use different details for staff.'
      });
    }
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

/**
 * GET /api/staff
 * List all staff with their profiles.
 */
router.get('/', async (req, res) => {
  try {
    const { category, engagementType, isActive, page = 1, limit = 50 } = req.query;
    const paging = parsePagination(page, limit, 100);

    const profileQuery = {};
    if (category) profileQuery.category = parseEnum(category, STAFF_CATEGORIES, 'category');
    if (engagementType) profileQuery.engagementType = parseEnum(engagementType, ENGAGEMENT_TYPES, 'engagementType');
    if (isActive !== undefined) profileQuery.isActive = isActive === 'true';

    const total = await StaffProfile.countDocuments(profileQuery);
    const profiles = await StaffProfile.find(profileQuery)
      .populate('user', 'name mobile email role isActive avatar')
      .populate('partnerOrg', 'name mobile')
      .populate('createdBy', 'name')
      .sort('-createdAt')
      .skip(paging.skip)
      .limit(paging.limit);

    res.json({
      success: true,
      data: profiles,
      pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) }
    });
  } catch (error) {
    console.error('❌ staff GET error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

/**
 * GET /api/staff/:id
 * Get one staff profile by StaffProfile ID.
 */
// This literal route must precede `/:id` so Express does not interpret
// "partners" as a StaffProfile ObjectId.
router.get('/partners', async (req, res) => {
  try {
    const { isActive, page = 1, limit = 50 } = req.query;
    const paging = parsePagination(page, limit, 100);
    const query = {};
    if (isActive !== undefined) query.isActive = isActive === 'true';

    const total = await DeliveryPartner.countDocuments(query);
    const partners = await DeliveryPartner.find(query)
      .populate('createdBy', 'name')
      .sort('-createdAt')
      .skip(paging.skip)
      .limit(paging.limit);

    res.json({
      success: true,
      data: partners,
      pagination: { total, page: paging.page, pages: Math.ceil(total / paging.limit) }
    });
  } catch (error) {
    console.error('❌ partner GET error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const profileId = parseObjectId(req.params.id, 'staffId');
    const profile = await StaffProfile.findById(profileId)
      .populate('user', 'name mobile email role isActive avatar createdAt')
      .populate('partnerOrg', 'name mobile email address')
      .populate('createdBy', 'name')
      .populate('updatedBy', 'name');

    if (!profile) return res.status(404).json({ success: false, message: 'Staff profile not found' });

    res.json({ success: true, data: profile });
  } catch (error) {
    console.error('❌ staff GET/:id error:', error);
    res.status(error.status || 500).json({ success: false, message: clientErrorMessage(error) });
  }
});

/**
 * PUT /api/staff/:id
 * Update staff profile fields. Managers cannot escalate to admin role.
 */
router.put('/:id', async (req, res) => {
  try {
    const profileId = parseObjectId(req.params.id, 'staffId');
    const { category, engagementType, partnerOrgId, employeeId, designation, joiningDate, notes, isActive } = req.body;

    const profile = await StaffProfile.findById(profileId).populate('user');
    if (!profile) return res.status(404).json({ success: false, message: 'Staff profile not found' });

    if (category !== undefined) profile.category = parseEnum(category, STAFF_CATEGORIES, 'category');
    if (engagementType !== undefined) {
      profile.engagementType = parseEnum(engagementType, ENGAGEMENT_TYPES, 'engagementType');
      if (profile.engagementType === 'external' && partnerOrgId) {
        const validatedPartnerId = parseObjectId(partnerOrgId, 'partnerOrgId');
        const partner = await DeliveryPartner.findById(validatedPartnerId);
        if (!partner || !partner.isActive) {
          return res.status(400).json({ success: false, message: 'Delivery partner not found or inactive' });
        }
        profile.partnerOrg = validatedPartnerId;
      } else if (profile.engagementType === 'internal') {
        profile.partnerOrg = null;
      }
    }
    if (employeeId !== undefined) profile.employeeId = employeeId;
    if (designation !== undefined) profile.designation = designation;
    if (joiningDate !== undefined) profile.joiningDate = joiningDate ? parseDateValue(joiningDate, 'joiningDate') : null;
    if (notes !== undefined) profile.notes = notes;
    if (isActive !== undefined) {
      profile.isActive = Boolean(isActive);
      // Also sync User.isActive
      if (profile.user) {
        profile.user.isActive = Boolean(isActive);
        await profile.user.save();
      }
    }
    profile.updatedBy = req.user._id;
    await profile.save();

    const action = isActive === false ? 'staff_deactivate' : 'staff_update';
    await createAuditLog(req.user._id, action, 'staff_profile', profile._id, { isActive, category, engagementType }, req);

    res.json({ success: true, data: profile });
  } catch (error) {
    console.error('❌ staff PUT error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DELIVERY PARTNERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/staff/partners
 * Create a new delivery partner organisation.
 */
router.post('/partners', async (req, res) => {
  try {
    const { name, contactPerson, mobile, email, address, notes } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Partner name is required' });

    const partner = await DeliveryPartner.create({
      name: name.trim(),
      contactPerson,
      mobile,
      email: email ? email.toLowerCase() : undefined,
      address,
      notes,
      createdBy: req.user._id
    });

    await createAuditLog(req.user._id, 'partner_create', 'delivery_partner', partner._id, { name }, req);
    res.status(201).json({ success: true, data: partner });
  } catch (error) {
    console.error('❌ partner POST error:', error);
    res.status(400).json({ success: false, message: clientErrorMessage(error) });
  }
});

/**
 * PUT /api/staff/partners/:id
 * Update or deactivate a delivery partner.
 */
router.put('/partners/:id', async (req, res) => {
  try {
    const partnerId = parseObjectId(req.params.id, 'partnerId');
    const { name, contactPerson, mobile, email, address, notes, isActive } = req.body;
    const partner = await DeliveryPartner.findById(partnerId);
    if (!partner) return res.status(404).json({ success: false, message: 'Partner not found' });

    if (name !== undefined) partner.name = name.trim();
    if (contactPerson !== undefined) partner.contactPerson = contactPerson;
    if (mobile !== undefined) partner.mobile = mobile;
    if (email !== undefined) partner.email = email ? email.toLowerCase() : undefined;
    if (address !== undefined) partner.address = address;
    if (notes !== undefined) partner.notes = notes;
    if (isActive !== undefined) partner.isActive = Boolean(isActive);
    await partner.save();

    const action = isActive === false ? 'partner_deactivate' : 'partner_update';
    await createAuditLog(req.user._id, action, 'delivery_partner', partner._id, { isActive }, req);
    res.json({ success: true, data: partner });
  } catch (error) {
    console.error('❌ partner PUT error:', error);
    res.status(error.status || 400).json({ success: false, message: clientErrorMessage(error) });
  }
});

module.exports = router;
