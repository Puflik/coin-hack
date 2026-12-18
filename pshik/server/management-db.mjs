import { createHash, randomUUID } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest();
export function fail(status, code, message = code) {
  throw Object.assign(new Error(message), { status, code });
}

const adminFields = 'id, login_normalized, display_name, can_manage_admins, disabled_at, created_at';
const eventsWithRoles = `SELECT e.*, COALESCE((SELECT jsonb_agg(
    jsonb_build_object('name', r.name, 'rate_psh', r.rate_psh, 'seats', r.seats) ORDER BY r.position)
    FROM event_roles r WHERE r.event_id = e.id), '[]'::jsonb) AS roles,
    (SELECT action FROM event_chain_operations WHERE event_id = e.id) AS chain_pending FROM events e`;
const productFields = 'id, title, description, photo_url, category, price_psh, stock, pickup_location, pickup_details, status';
const ordersWithItems = `SELECT o.id, o.wallet_address, o.status, o.total_psh, o.payment_tx_hash, o.created_at, o.paid_at, o.picked_up_at,
  (SELECT jsonb_agg(to_jsonb(i) - 'order_id' ORDER BY i.product_id) FROM shop_order_items i WHERE i.order_id = o.id) AS items
  FROM shop_orders o`;

export function managementDb(pool) {
  const rows = async (db, query, values) => (await db.query(query, values)).rows;
  const one = async (db, query, values) => (await rows(db, query, values))[0];
  const transaction = async (run) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  const walletLock = (db, wallet) => one(db, 'SELECT address FROM wallets WHERE address = $1 FOR UPDATE', [wallet]);

  async function bootstrapAdmin(login, name, passwordHash) {
    await pool.query(`INSERT INTO admin_accounts (id, login_normalized, display_name, password_hash, can_manage_admins)
      VALUES ($1, $2, $3, $4, true) ON CONFLICT DO NOTHING`, [randomUUID(), login, name, passwordHash]);
    const admin = await one(pool, `SELECT ${adminFields} FROM admin_accounts WHERE can_manage_admins`);
    if (!admin) fail(409, 'admin_login_taken', 'Логин основного администратора занят');
    return admin;
  }

  async function inviteAdmin(actor, body, token) {
    const admin = await one(pool, `INSERT INTO admin_accounts
      (id, login_normalized, display_name, invited_by, invitation_hash, invitation_expires_at)
      VALUES ($1, $2, $3, $4, $5, now() + interval '1 day')
      ON CONFLICT (login_normalized) DO NOTHING RETURNING ${adminFields}`,
    [randomUUID(), body.login, body.name, actor, hash(token)]);
    if (!admin) fail(409, 'admin_login_taken', 'Этот логин уже занят');
    return admin;
  }

  const activateAdmin = (login, token, passwordHash) => one(pool, `UPDATE admin_accounts SET password_hash = $3,
    invitation_hash = NULL, invitation_expires_at = NULL WHERE login_normalized = $1 AND invitation_hash = $2
    AND invitation_expires_at > now() AND disabled_at IS NULL RETURNING ${adminFields}`, [login, hash(token), passwordHash]);

  const adminSession = (token) => token && one(pool, `SELECT ${adminFields.split(', ').map((field) => 'a.' + field).join(', ')}
    FROM admin_sessions s JOIN admin_accounts a ON a.id = s.admin_id
    WHERE s.token_hash = $1 AND s.expires_at > now() AND a.disabled_at IS NULL`, [hash(token)]);

  const deleteAdminSession = (token) => token && pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hash(token)]);

  const disableAdmin = (id) => transaction(async (db) => {
    const admin = await one(db, `UPDATE admin_accounts SET disabled_at = now()
      WHERE id = $1 AND NOT can_manage_admins AND disabled_at IS NULL RETURNING ${adminFields}`, [id]);
    if (!admin) fail(409, 'admin_cannot_be_disabled');
    await db.query('DELETE FROM admin_sessions WHERE admin_id = $1', [id]);
    return admin;
  });

  const listEvents = (admin) => rows(pool, `${eventsWithRoles}
    ${admin ? '' : "WHERE e.status IN ('published', 'closed')"} ORDER BY e.starts_at, e.id`);
  const getEvent = (id, admin) => one(pool, `${eventsWithRoles}
    WHERE e.id = $1 ${admin ? '' : "AND e.status IN ('published', 'closed')"}`, [id]);
  const getEventByProgram = (id) => one(pool, `${eventsWithRoles} WHERE e.chain_program_id = $1`, [id]);

  function saveEvent(id, event, admin, { create = false, preserveRoles = false } = {}) {
    return transaction(async (db) => {
      const values = [id, event.title, event.description, event.photo_url ?? null, event.location, event.organizer, event.rules,
        event.starts_at, event.ends_at, event.budget_psh, event.status, admin];
      const saved = await one(db, create
        ? `INSERT INTO events (id, title, description, photo_url, location, organizer, rules, starts_at, ends_at,
             budget_psh, status, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`
        : `UPDATE events SET title = $2, description = $3, photo_url = $4, location = $5, organizer = $6, rules = $7,
             starts_at = $8, ends_at = $9, budget_psh = $10, status = $11, updated_by = $12, updated_at = now()
             WHERE id = $1 AND status <> 'archived' AND (status = 'draft' OR $11 <> 'draft')
             AND NOT EXISTS (SELECT 1 FROM event_chain_operations WHERE event_id = $1) RETURNING id`, values);
      if (!saved) fail(409, 'event_not_editable');
      if (!preserveRoles) {
        await db.query('DELETE FROM event_roles WHERE event_id = $1', [id]);
        await db.query(`INSERT INTO event_roles (event_id, position, name, rate_psh, seats)
          SELECT $1, position, role->>'name', (role->>'rate_psh')::integer, (role->>'seats')::integer
          FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS r(role, position)`, [id, JSON.stringify(event.roles)]);
      }
      return one(db, `${eventsWithRoles} WHERE e.id = $1`, [id]);
    });
  }

  const addEventOperation = (id, actor, action, hashValue, raw) => one(pool, `INSERT INTO event_chain_operations
    (event_id, admin_id, action, tx_hash, signed_transaction) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
  [id, actor, action, hashValue, raw]);

  async function finishEventOperation(operation, publication) {
    return transaction(async (db) => {
      const { event_id: id, tx_hash: hashValue, admin_id: actor, action } = operation;
      const pending = await one(db, `DELETE FROM event_chain_operations WHERE event_id = $1 AND tx_hash = $2 RETURNING event_id`,
        [id, hashValue]);
      if (pending && publication) {
        if (action === 'publish') {
          await db.query(`UPDATE events SET status = 'published', chain_program_id = $2, publication_tx_hash = $3,
            budget_psh = $4, updated_by = $5, updated_at = now() WHERE id = $1`,
          [id, publication.id, hashValue, publication.budget, actor]);
        } else {
          await db.query("UPDATE events SET status = 'archived', updated_by = $2, updated_at = now() WHERE id = $1", [id, actor]);
        }
      }
      return one(db, `${eventsWithRoles} WHERE e.id = $1`, [id]);
    });
  }

  async function setFreeEnrollment(id, owner, role) {
    return transaction(async (db) => {
      const event = await one(db, 'SELECT * FROM events WHERE id = $1 FOR UPDATE', [id]);
      if (!event || event.status !== 'published' || new Date(event.ends_at) <= new Date()) {
        fail(409, 'enrollment_closed', 'Запись на мероприятие закрыта');
      }
      const existing = await one(db, 'SELECT role_position FROM event_enrollments WHERE event_id = $1 AND wallet_address = $2', [id, owner]);
      if (role === null) {
        await db.query('DELETE FROM event_enrollments WHERE event_id = $1 AND wallet_address = $2', [id, owner]);
      } else if (existing?.role_position !== role) {
        if (existing) fail(409, 'already_enrolled', 'Сначала отмените текущую запись');
        const available = await one(db, `SELECT seats - (SELECT count(*) FROM event_enrollments
          WHERE event_id = $1 AND role_position = $2) AS seats FROM event_roles WHERE event_id = $1 AND position = $2`, [id, role]);
        if (!available || Number(available.seats) < 1) fail(409, 'no_seats', 'Для этой роли нет свободных мест');
        await db.query('INSERT INTO event_enrollments (event_id, wallet_address, role_position) VALUES ($1,$2,$3)', [id, owner, role]);
      }
    });
  }

  const listProducts = (admin) => rows(pool, `SELECT ${productFields} FROM products
    ${admin ? '' : "WHERE status = 'active'"} ORDER BY title, id`);
  const getProduct = (id, admin) => one(pool, `SELECT ${productFields} FROM products
    WHERE id = $1 ${admin ? '' : "AND status = 'active'"}`, [id]);

  async function saveProduct(id, product, admin, create = false) {
    const values = [id, product.title, product.description, product.photo_url ?? null, product.category, product.price_psh,
      product.stock ?? null, product.pickup_location, product.pickup_details, product.status, admin];
    const saved = await one(pool, create
      ? `INSERT INTO products (id, title, description, photo_url, category, price_psh, stock, pickup_location,
           pickup_details, status, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
           RETURNING ${productFields}`
      : `UPDATE products SET title = $2, description = $3, photo_url = $4, category = $5, price_psh = $6, stock = COALESCE($7, stock),
           pickup_location = $8, pickup_details = $9, status = $10, updated_by = $11, updated_at = now()
           WHERE id = $1 AND status <> 'archived' AND (status = 'draft' OR $10 <> 'draft') RETURNING ${productFields}`, values);
    if (!saved) fail(409, 'product_not_editable');
    return saved;
  }

  async function archive(table, id, admin) {
    const result = await pool.query(`UPDATE ${table} SET status = 'archived', updated_by = $2, updated_at = now()
      WHERE id = $1`, [id, admin]);
    if (!result.rowCount) fail(404, 'not_found');
  }

  const cartItems = (db, wallet) => rows(db, `SELECT p.id AS product_id, p.title, p.photo_url, p.price_psh, p.status,
    p.stock, p.pickup_location, p.pickup_details, c.quantity FROM cart_items c JOIN products p ON p.id = c.product_id
    WHERE c.wallet_address = $1 ORDER BY p.id`, [wallet]);

  const setCartItem = (wallet, id, quantity) => transaction(async (db) => {
    await walletLock(db, wallet);
    if (await one(db, "SELECT id FROM shop_orders WHERE wallet_address = $1 AND status = 'paying'", [wallet])) {
      fail(409, 'payment_pending', 'Дождитесь проверки оплаты');
    }
    if (!quantity) {
      await db.query('DELETE FROM cart_items WHERE wallet_address = $1 AND product_id = $2', [wallet, id]);
    } else {
      const product = await one(db, "SELECT stock FROM products WHERE id = $1 AND status = 'active'", [id]);
      if (!product) fail(404, 'product_not_found');
      if (product.stock < quantity) fail(409, 'insufficient_stock');
      const cart = await cartItems(db, wallet);
      if (cart.length >= 40 && !cart.some((item) => item.product_id === id)) fail(409, 'cart_limit');
      await db.query(`INSERT INTO cart_items (wallet_address, product_id, quantity) VALUES ($1,$2,$3)
        ON CONFLICT (wallet_address, product_id) DO UPDATE SET quantity = excluded.quantity`, [wallet, id, quantity]);
    }
    return cartItems(db, wallet);
  });

  const getOrder = (db, id, wallet) => one(db, `${ordersWithItems} WHERE o.id = $1 AND o.wallet_address = $2`, [id, wallet]);
  const quoteOrder = (wallet, id) => transaction(async (db) => {
    await walletLock(db, wallet);
    const existing = await getOrder(db, id, wallet);
    if (existing) return existing;
    const cart = await cartItems(db, wallet);
    if (!cart.length) fail(409, 'cart_empty');
    if (cart.some((item) => item.status !== 'active' || item.stock < item.quantity)) fail(409, 'insufficient_stock');
    const total = cart.reduce((sum, item) => sum + item.price_psh * item.quantity, 0);
    const order = await one(db, `INSERT INTO shop_orders (id, wallet_address, status, total_psh)
      VALUES ($1,$2,'quoted',$3) ON CONFLICT DO NOTHING RETURNING id`, [id, wallet, total]);
    if (!order) fail(409, 'checkout_key_taken');
    await db.query(`INSERT INTO shop_order_items (order_id, product_id, title, quantity, unit_price_psh, pickup_location, pickup_details)
      SELECT $1, product_id, title, quantity, price_psh, pickup_location, pickup_details
      FROM jsonb_to_recordset($2::jsonb) AS i(product_id uuid, title text, quantity smallint,
        price_psh integer, pickup_location text, pickup_details text)`, [id, JSON.stringify(cart)]);
    return getOrder(db, id, wallet);
  });

  const beginPayment = (wallet, id, hashValue, raw) => transaction(async (db) => {
    await walletLock(db, wallet);
    const order = await getOrder(db, id, wallet);
    if (!order) fail(404, 'order_not_found');
    if (order.status !== 'quoted' || Date.now() - new Date(order.created_at).getTime() >= 10 * 60 * 1000) {
      fail(409, 'quote_expired');
    }
    const pending = await one(db, "SELECT id FROM shop_orders WHERE wallet_address = $1 AND status = 'paying'", [wallet]);
    if (pending) fail(409, 'payment_pending');
    const cart = await cartItems(db, wallet);
    if (cart.length !== order.items.length || order.items.some((item, index) =>
      item.product_id !== cart[index].product_id || item.quantity !== cart[index].quantity)) {
      fail(409, 'cart_changed', 'Корзина изменилась. Оформите заказ заново.');
    }
    for (const item of order.items) {
      const reserved = await one(db, `UPDATE products SET stock = stock - $2
        WHERE id = $1 AND stock >= $2 AND price_psh = $3 AND status = 'active' RETURNING id`,
      [item.product_id, item.quantity, item.unit_price_psh]);
      if (!reserved) fail(409, 'catalog_changed');
    }
    return one(db, `UPDATE shop_orders SET status = 'paying', payment_tx_hash = $2, pending_transaction = $3
      WHERE id = $1 RETURNING id, wallet_address, payment_tx_hash, pending_transaction`, [id, hashValue, raw]);
  });

  const finishPayment = (payment, paid) => transaction(async (db) => {
    const { id, wallet_address: wallet } = payment;
    await walletLock(db, wallet);
    const order = await getOrder(db, id, wallet);
    if (order.status !== 'paying') return order;
    for (const item of order.items) {
      const args = [wallet, item.product_id, item.quantity];
      if (paid) {
        await db.query('DELETE FROM cart_items WHERE wallet_address = $1 AND product_id = $2 AND quantity <= $3', args);
        await db.query('UPDATE cart_items SET quantity = quantity - $3 WHERE wallet_address = $1 AND product_id = $2', args);
      } else {
        await db.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [item.product_id, item.quantity]);
      }
    }
    await db.query(`UPDATE shop_orders SET status = $2, pending_transaction = NULL, paid_at = CASE WHEN $2 = 'paid' THEN now() END
      WHERE id = $1`, [id, paid ? 'paid' : 'failed']);
    return getOrder(db, id, wallet);
  });

  return {
    bootstrapAdmin, inviteAdmin, activateAdmin, adminSession, deleteAdminSession, disableAdmin,
    adminByLogin: (login) => one(pool, 'SELECT * FROM admin_accounts WHERE login_normalized = $1 AND disabled_at IS NULL', [login]),
    canIssue: async (id, program) => Boolean(await one(pool, `SELECT 1 FROM admin_accounts a
      JOIN events e ON e.chain_program_id=$2 WHERE a.id=$1 AND a.disabled_at IS NULL
      AND (a.can_manage_admins OR e.created_by=a.id)`, [id,program])),
    listAdmins: () => rows(pool, `SELECT ${adminFields} FROM admin_accounts ORDER BY created_at, id`),
    addAdminSession: (admin, token) => pool.query(`INSERT INTO admin_sessions (token_hash, admin_id, expires_at)
      VALUES ($1,$2,now() + interval '8 hours')`, [hash(token), admin]),
    listEvents, getEvent, getEventByProgram, saveEvent, archiveEvent: (id, admin) => archive('events', id, admin),
    listEventPrograms: () => rows(pool, `${eventsWithRoles} WHERE e.chain_program_id IS NOT NULL`),
    eventOperation: (id) => one(pool, 'SELECT * FROM event_chain_operations WHERE event_id = $1', [id]),
    pendingEventOperations: () => rows(pool, 'SELECT * FROM event_chain_operations ORDER BY created_at'),
    addEventOperation, finishEventOperation, setFreeEnrollment,
    freeEnrollmentCounts: (id) => rows(pool, `SELECT role_position, count(*)::integer AS total
      FROM event_enrollments WHERE event_id = $1 GROUP BY role_position`, [id]),
    freeEnrollment: (id, owner) => one(pool, 'SELECT role_position FROM event_enrollments WHERE event_id = $1 AND wallet_address = $2', [id, owner]),
    freeStudentEnrollments: (owner) => rows(pool, 'SELECT event_id FROM event_enrollments WHERE wallet_address = $1', [owner]),
    studentProfile: (wallet) => one(pool, 'SELECT display_name, group_name FROM wallets WHERE address = $1', [wallet]),
    checkins: (id) => rows(pool, 'SELECT wallet_address, checked_in_at FROM event_checkins WHERE event_id = $1', [id]),
    checkin: (id, wallet) => one(pool, 'SELECT checked_in_at FROM event_checkins WHERE event_id = $1 AND wallet_address = $2', [id, wallet]),
    markPresent: (id, wallet, admin) => one(pool, `INSERT INTO event_checkins (event_id, wallet_address, checked_in_by)
      VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING checked_in_at`, [id, wallet, admin]),
    readyOrders: (wallet) => rows(pool, `${ordersWithItems} WHERE o.wallet_address = $1 AND o.status = 'paid'
      AND o.picked_up_at IS NULL ORDER BY o.created_at`, [wallet]),
    pickup: (id, wallet, admin) => one(pool, `UPDATE shop_orders SET picked_up_at = now(), picked_up_by = $3
      WHERE id = $1 AND wallet_address = $2 AND status = 'paid' AND picked_up_at IS NULL RETURNING id, picked_up_at`, [id, wallet, admin]),
    freeParticipants: (id) => rows(pool, `SELECT w.address, w.display_name, w.group_name, e.role_position
      FROM event_enrollments e JOIN wallets w ON w.address = e.wallet_address WHERE e.event_id = $1 ORDER BY e.enrolled_at`, [id]),
    profilesByMember: (members) => rows(pool, 'SELECT member_id, address, display_name, group_name FROM wallets WHERE member_id = ANY($1::text[])', [members]),
    listProducts, getProduct, saveProduct, archiveProduct: (id, admin) => archive('products', id, admin),
    restockProduct: (id, amount, admin) => one(pool, `UPDATE products SET stock = stock + $2,
      updated_by = $3, updated_at = now() WHERE id = $1 AND status <> 'archived' AND stock + $2 <= 1000000
      RETURNING ${productFields}`, [id, amount, admin]),
    cartItems: (wallet) => cartItems(pool, wallet), setCartItem, quoteOrder, beginPayment, finishPayment,
    getOrder: (id, wallet) => getOrder(pool, id, wallet),
    listOrders: (wallet) => rows(pool, `${ordersWithItems} WHERE o.status <> 'quoted'
      ${wallet ? 'AND o.wallet_address = $1' : ''} ORDER BY o.created_at DESC LIMIT 100`, wallet ? [wallet] : []),
    ordersByPaymentHashes: (hashes, wallet = null) => hashes.length ? rows(pool, `SELECT id, wallet_address, total_psh, payment_tx_hash
      FROM shop_orders WHERE status = 'paid' AND payment_tx_hash = ANY($1::text[])
      AND ($2::text IS NULL OR wallet_address = $2)`, [hashes, wallet]) : [],
    pendingPayments: () => rows(pool, `SELECT id, wallet_address, payment_tx_hash, pending_transaction
      FROM shop_orders WHERE status = 'paying' ORDER BY created_at LIMIT 100`),
    purgeExpired: async () => {
      await pool.query('DELETE FROM admin_sessions WHERE expires_at <= now()');
      await pool.query(`DELETE FROM shop_orders WHERE status = 'quoted' AND created_at < now() - interval '1 day'`);
    },
  };
}
