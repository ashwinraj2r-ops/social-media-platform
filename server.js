const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const dotenv = require('dotenv');
const { initDb, run, get, all } = require('./database');

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-12345';

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Initialize database before starting server
initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server is running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });

// Authentication Middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
  });
};

// ==========================================
// AUTH ENDPOINTS
// ==========================================

// Register
app.post('/api/auth/register', async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'All fields are required' });
  }

  if (username.length < 3 || password.length < 6) {
    return res.status(400).json({
      error: 'Username must be at least 3 chars, password at least 6 chars',
    });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const avatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(username)}&background=random&color=fff&size=128`;
    
    const result = await run(
      'INSERT INTO users (username, email, password_hash, avatar_url) VALUES (?, ?, ?, ?)',
      [username.trim(), email.trim().toLowerCase(), passwordHash, avatarUrl]
    );

    const token = jwt.sign({ id: result.id, username }, JWT_SECRET, { expiresIn: '7d' });

    res.status(201).json({
      message: 'User registered successfully',
      token,
      user: {
        id: result.id,
        username,
        email,
        avatar_url: avatarUrl,
        bio: '',
      },
    });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed: users.username')) {
      return res.status(400).json({ error: 'Username is already taken' });
    }
    if (err.message.includes('UNIQUE constraint failed: users.email')) {
      return res.status(400).json({ error: 'Email is already registered' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  try {
    const user = await get('SELECT * FROM users WHERE username = ?', [username.trim()]);
    if (!user) {
      return res.status(400).json({ error: 'Invalid username or password' });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(400).json({ error: 'Invalid username or password' });
    }

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        bio: user.bio,
        avatar_url: user.avatar_url,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get Current User
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const user = await get('SELECT id, username, email, bio, avatar_url, created_at FROM users WHERE id = ?', [req.user.id]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(user);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ==========================================
// USER ENDPOINTS
// ==========================================

// Get All Users (with Follow Status)
app.get('/api/users', authenticateToken, async (req, res) => {
  try {
    // List all users except self, order by username
    const users = await all(
      `SELECT id, username, bio, avatar_url,
              (SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = users.id) AS is_following
       FROM users
       WHERE id != ?
       ORDER BY username ASC`,
      [req.user.id, req.user.id]
    );
    res.json(users);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Get Specific User Profile by Username
app.get('/api/users/:username', authenticateToken, async (req, res) => {
  const { username } = req.params;

  try {
    const profileUser = await get('SELECT id, username, bio, avatar_url, created_at FROM users WHERE username = ?', [username]);
    if (!profileUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Get following count
    const following = await all('SELECT followed_id FROM follows WHERE follower_id = ?', [profileUser.id]);
    // Get followers count
    const followers = await all('SELECT follower_id FROM follows WHERE followed_id = ?', [profileUser.id]);
    // Check if current user is following this profile user
    const followStatus = await get('SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = ?', [req.user.id, profileUser.id]);

    // Get profile user posts
    const posts = await all(
      `SELECT p.*, u.username, u.avatar_url,
              (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
              (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
              (SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?) AS is_liked
       FROM posts p
       JOIN users u ON p.user_id = u.id
       WHERE p.user_id = ?
       ORDER BY p.created_at DESC`,
      [req.user.id, profileUser.id]
    );

    res.json({
      user: {
        id: profileUser.id,
        username: profileUser.username,
        bio: profileUser.bio,
        avatar_url: profileUser.avatar_url,
        created_at: profileUser.created_at,
        followers_count: followers.length,
        following_count: following.length,
        is_following: !!followStatus,
      },
      posts,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Edit Profile
app.put('/api/users/profile', authenticateToken, async (req, res) => {
  const { bio, avatar_url } = req.body;

  try {
    const currentAvatar = avatar_url && avatar_url.trim() !== '' 
      ? avatar_url.trim() 
      : `https://ui-avatars.com/api/?name=${encodeURIComponent(req.user.username)}&background=random&color=fff&size=128`;

    await run(
      'UPDATE users SET bio = ?, avatar_url = ? WHERE id = ?',
      [bio ? bio.trim() : '', currentAvatar, req.user.id]
    );

    res.json({
      message: 'Profile updated successfully',
      user: {
        id: req.user.id,
        username: req.user.username,
        bio: bio ? bio.trim() : '',
        avatar_url: currentAvatar,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Follow User
app.post('/api/users/:id/follow', authenticateToken, async (req, res) => {
  const followedId = parseInt(req.params.id);
  const followerId = req.user.id;

  if (followedId === followerId) {
    return res.status(400).json({ error: 'You cannot follow yourself' });
  }

  try {
    const userToFollow = await get('SELECT id FROM users WHERE id = ?', [followedId]);
    if (!userToFollow) {
      return res.status(404).json({ error: 'User to follow does not exist' });
    }

    await run('INSERT INTO follows (follower_id, followed_id) VALUES (?, ?)', [followerId, followedId]);
    res.json({ message: 'User followed successfully', is_following: true });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'You already follow this user', is_following: true });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Unfollow User
app.post('/api/users/:id/unfollow', authenticateToken, async (req, res) => {
  const followedId = parseInt(req.params.id);
  const followerId = req.user.id;

  try {
    const result = await run('DELETE FROM follows WHERE follower_id = ? AND followed_id = ?', [followerId, followedId]);
    if (result.changes === 0) {
      return res.status(400).json({ error: 'You are not following this user', is_following: false });
    }
    res.json({ message: 'User unfollowed successfully', is_following: false });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ==========================================
// POST ENDPOINTS
// ==========================================

// Get Posts Feed
app.get('/api/posts', authenticateToken, async (req, res) => {
  const feedType = req.query.feed || 'all'; // 'all' or 'following'

  try {
    let posts;
    if (feedType === 'following') {
      // Get posts of users current user is following + own posts
      posts = await all(
        `SELECT p.*, u.username, u.avatar_url,
                (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
                (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
                (SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?) AS is_liked
         FROM posts p
         JOIN users u ON p.user_id = u.id
         WHERE p.user_id = ? OR p.user_id IN (SELECT followed_id FROM follows WHERE follower_id = ?)
         ORDER BY p.created_at DESC`,
        [req.user.id, req.user.id, req.user.id]
      );
      
      // Fallback: if they follow nobody or there are zero following posts, show general feed
      if (posts.length === 0) {
        posts = await all(
          `SELECT p.*, u.username, u.avatar_url,
                  (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
                  (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
                  (SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?) AS is_liked
           FROM posts p
           JOIN users u ON p.user_id = u.id
           ORDER BY p.created_at DESC`,
          [req.user.id]
        );
      }
    } else {
      // Global feed
      posts = await all(
        `SELECT p.*, u.username, u.avatar_url,
                (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
                (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
                (SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?) AS is_liked
         FROM posts p
         JOIN users u ON p.user_id = u.id
         ORDER BY p.created_at DESC`,
        [req.user.id]
      );
    }
    res.json(posts);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Create Post
app.post('/api/posts', authenticateToken, async (req, res) => {
  const { content, image_url } = req.body;

  if (!content || content.trim() === '') {
    return res.status(400).json({ error: 'Post content cannot be empty' });
  }

  try {
    const result = await run(
      'INSERT INTO posts (user_id, content, image_url) VALUES (?, ?, ?)',
      [req.user.id, content.trim(), image_url ? image_url.trim() : '']
    );

    const post = await get(
      `SELECT p.*, u.username, u.avatar_url,
              0 AS likes_count,
              0 AS comments_count,
              0 AS is_liked
       FROM posts p
       JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`,
      [result.id]
    );

    res.status(201).json(post);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Delete Post
app.delete('/api/posts/:id', authenticateToken, async (req, res) => {
  const postId = parseInt(req.params.id);

  try {
    const post = await get('SELECT user_id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    if (post.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to delete this post' });
    }

    await run('DELETE FROM posts WHERE id = ?', [postId]);
    res.json({ message: 'Post deleted successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ==========================================
// COMMENT ENDPOINTS
// ==========================================

// Get Post Comments
app.get('/api/posts/:id/comments', authenticateToken, async (req, res) => {
  const postId = parseInt(req.params.id);

  try {
    const comments = await all(
      `SELECT c.*, u.username, u.avatar_url
       FROM comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.post_id = ?
       ORDER BY c.created_at ASC`,
      [postId]
    );
    res.json(comments);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Add Comment to Post
app.post('/api/posts/:id/comments', authenticateToken, async (req, res) => {
  const postId = parseInt(req.params.id);
  const { content } = req.body;

  if (!content || content.trim() === '') {
    return res.status(400).json({ error: 'Comment content cannot be empty' });
  }

  try {
    const post = await get('SELECT id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    const result = await run(
      'INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)',
      [postId, req.user.id, content.trim()]
    );

    const comment = await get(
      `SELECT c.*, u.username, u.avatar_url
       FROM comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.id = ?`,
      [result.id]
    );

    res.status(201).json(comment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ==========================================
// LIKE ENDPOINTS
// ==========================================

// Like Post
app.post('/api/posts/:id/like', authenticateToken, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  try {
    const post = await get('SELECT id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    await run('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId]);
    res.json({ message: 'Post liked', is_liked: true });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'Post already liked', is_liked: true });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Unlike Post
app.post('/api/posts/:id/unlike', authenticateToken, async (req, res) => {
  const postId = parseInt(req.params.id);
  const userId = req.user.id;

  try {
    const result = await run('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId]);
    if (result.changes === 0) {
      return res.status(400).json({ error: 'Post not liked yet', is_liked: false });
    }
    res.json({ message: 'Post unliked', is_liked: false });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});
