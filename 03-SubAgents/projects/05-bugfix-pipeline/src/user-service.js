/**
 * 用户服务
 * 包含一个竞态条件 bug 供练习
 */

class UserService {
  constructor(db) {
    this.db = db;
    this.cache = new Map();
  }

  /**
   * 获取用户
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async getUser(userId) {
    // 先查缓存
    if (this.cache.has(userId)) {
      // 修复：返回浅拷贝，防止外部修改影响缓存中的原始对象
      return { ...this.cache.get(userId) };
    }

    // 查数据库
    const user = await this.db.query(
      'SELECT * FROM users WHERE id = $1',
      [userId]
    );

    if (user) {
      this.cache.set(userId, user);
    }

    // 修复：返回浅拷贝，防止外部修改影响缓存中的原始对象
    return user ? { ...user } : user;
  }

  /**
   * 更新用户积分
   * 修复：使用原子 SQL 操作，避免并发时的竞态条件
   *
   * @param {string} userId
   * @param {number} points
   * @param {object} [client] - 可选的事务客户端，用于在事务中执行
   * @returns {Promise<object>}
   */
  async addPoints(userId, points, client) {
    const dbClient = client || this.db;

    // 使用原子操作更新积分，RETURNING 返回更新后的真实值
    const result = await dbClient.query(
      'UPDATE users SET points = COALESCE(points, 0) + $2 WHERE id = $1 RETURNING points',
      [userId, points]
    );

    if (!result || result.length === 0) {
      throw new Error('User not found');
    }

    const newPoints = result[0].points;

    // 更新缓存：写入新对象，不修改旧引用
    const cachedUser = this.cache.get(userId);
    if (cachedUser) {
      this.cache.set(userId, { ...cachedUser, points: newPoints });
    }

    return { userId, newPoints };
  }

  /**
   * 转移积分
   * 修复：使用事务保证原子性，失败时回滚并清除相关缓存
   *
   * @param {string} fromUserId
   * @param {string} toUserId
   * @param {number} points
   */
  async transferPoints(fromUserId, toUserId, points) {
    if (points <= 0) {
      throw new Error('转出积分必须大于 0');
    }

    // 检查数据库是否支持事务接口
    if (!this.db.beginTransaction) {
      // 不支持事务时回退到非事务模式（保留原有行为，但增加余额检查）
      const fromUser = await this.getUser(fromUserId);
      if (!fromUser) {
        throw new Error('转出用户不存在');
      }
      if ((fromUser.points || 0) < points) {
        throw new Error('转出用户积分不足');
      }
      await this.addPoints(fromUserId, -points);
      await this.addPoints(toUserId, points);
      return { from: fromUserId, to: toUserId, points };
    }

    const client = await this.db.beginTransaction();
    try {
      // 在事务内查询转出用户余额
      const fromResult = await client.query(
        'SELECT points FROM users WHERE id = $1 FOR UPDATE',
        [fromUserId]
      );
      if (!fromResult || fromResult.length === 0) {
        throw new Error('转出用户不存在');
      }
      const currentPoints = fromResult[0].points || 0;
      if (currentPoints < points) {
        throw new Error('转出用户积分不足');
      }

      // 在事务内执行两个原子操作
      await this.addPoints(fromUserId, -points, client);
      await this.addPoints(toUserId, points, client);

      await this.db.commit(client);
      return { from: fromUserId, to: toUserId, points };
    } catch (error) {
      // 回滚事务
      try {
        await this.db.rollback(client);
      } catch (rollbackError) {
        // 回滚失败时记录但不掩盖原始错误
      }
      // 清除相关缓存，防止缓存与数据库不一致
      this.clearCache(fromUserId);
      this.clearCache(toUserId);
      throw error;
    }
  }

  /**
   * 批量获取用户
   * @param {string[]} userIds
   * @returns {Promise<object[]>}
   */
  async getUsers(userIds) {
    const results = [];

    // BUG: N+1 查询问题
    for (const userId of userIds) {
      const user = await this.getUser(userId);
      if (user) {
        results.push(user);
      }
    }

    return results;
  }

  /**
   * 清除缓存
   * @param {string} userId
   */
  clearCache(userId) {
    if (userId) {
      this.cache.delete(userId);
    } else {
      this.cache.clear();
    }
  }
}

module.exports = { UserService };
