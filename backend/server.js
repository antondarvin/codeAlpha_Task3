const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { connectDB } = require('./db');
const { User, Project, Task, Comment } = require('./models');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'task3_secret_key_12345';

// Middlewares
app.use(cors());
app.use(express.json());

// Serve static frontend files if they exist (production/fallback)
app.use(express.static(path.join(__dirname, '../frontend')));

// WebSocket client registry: Map of client -> projectId
const clients = new Map();

// Helper to broadcast to a specific project
const broadcastToProject = (projectId, messageData, excludeClient = null) => {
  const payload = JSON.stringify(messageData);
  clients.forEach((clientProjId, ws) => {
    if (clientProjId === projectId && ws !== excludeClient && ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  });
};

// Handle WebSocket connection upgrade
server.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request);
  });
});

// WebSocket Server Logic
wss.on('connection', (ws) => {
  console.log('New WebSocket Connection');

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'join_project') {
        clients.set(ws, data.projectId);
        console.log(`Client joined project: ${data.projectId}`);
      }
    } catch (err) {
      console.error('WebSocket message error:', err);
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('WebSocket Client Disconnected');
  });
});

// JWT Authentication Middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ error: 'Access token required' });

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = decoded;
    next();
  });
};

// API Routes

// --- Auth Routes ---
app.post('/api/auth/register', async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) {
    return res.status(400).json({ error: 'All fields are required' });
  }

  try {
    const existingUser = await User.findOne({ $or: [{ username }, { email }] });
    if (existingUser) {
      return res.status(400).json({ error: 'Username or Email already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Pick a vibrant color hue
    const hues = [15, 45, 135, 200, 265, 325];
    const randomHue = hues[Math.floor(Math.random() * hues.length)];
    const avatarColor = `hsl(${randomHue}, 70%, 55%)`;

    const user = new User({ username, email, passwordHash, avatarColor });
    await user.save();

    const token = jwt.sign({ id: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: { id: user._id, username: user.username, email: user.email, avatarColor: user.avatarColor } });
  } catch (error) {
    res.status(500).json({ error: 'Registration failed. Server error.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and Password are required' });
  }

  try {
    const user = await User.findOne({ username });
    if (!user) return res.status(400).json({ error: 'Invalid credentials' });

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });

    const token = jwt.sign({ id: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.status(200).json({ token, user: { id: user._id, username: user.username, email: user.email, avatarColor: user.avatarColor } });
  } catch (error) {
    res.status(500).json({ error: 'Login failed. Server error.' });
  }
});

app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-passwordHash');
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.status(200).json(user);
  } catch (error) {
    res.status(500).json({ error: 'Fetch user failed' });
  }
});

// --- Project Routes ---
app.get('/api/projects', authenticateToken, async (req, res) => {
  try {
    // Find projects where the user is either the owner or in members array
    const projects = await Project.find({
      $or: [{ owner: req.user.id }, { members: req.user.id }]
    })
    .populate('owner', 'username email avatarColor')
    .populate('members', 'username email avatarColor')
    .sort({ updatedAt: -1 });

    res.status(200).json(projects);
  } catch (error) {
    res.status(500).json({ error: 'Fetch projects failed' });
  }
});

app.post('/api/projects', authenticateToken, async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Project name is required' });

  try {
    const project = new Project({
      name,
      description,
      owner: req.user.id,
      members: [req.user.id]
    });
    await project.save();
    
    const populatedProject = await Project.findById(project._id)
      .populate('owner', 'username email avatarColor')
      .populate('members', 'username email avatarColor');

    res.status(201).json(populatedProject);
  } catch (error) {
    res.status(500).json({ error: 'Create project failed' });
  }
});

// Invite member to project
app.post('/api/projects/:projectId/members', authenticateToken, async (req, res) => {
  const { projectId } = req.params;
  const { usernameOrEmail } = req.body;

  if (!usernameOrEmail) return res.status(400).json({ error: 'Username or Email is required' });

  try {
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    // Only owner or existing members can invite
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Not authorized to invite to this project' });
    }

    const invitee = await User.findOne({
      $or: [{ username: usernameOrEmail }, { email: usernameOrEmail }]
    });

    if (!invitee) return res.status(404).json({ error: 'User not found' });

    if (project.members.includes(invitee._id)) {
      return res.status(400).json({ error: 'User is already a member of this project' });
    }

    project.members.push(invitee._id);
    await project.save();

    const populatedProject = await Project.findById(projectId)
      .populate('owner', 'username email avatarColor')
      .populate('members', 'username email avatarColor');

    // Notify other project members about the new invite
    broadcastToProject(projectId, {
      type: 'member_added',
      projectId,
      project: populatedProject,
      newMember: { id: invitee._id, username: invitee.username }
    });

    res.status(200).json(populatedProject);
  } catch (error) {
    res.status(500).json({ error: 'Add member failed' });
  }
});

// --- Task Routes ---
app.get('/api/projects/:projectId/tasks', authenticateToken, async (req, res) => {
  const { projectId } = req.params;
  try {
    // Check if user is member of project
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const tasks = await Task.find({ project: projectId })
      .populate('assignee', 'username email avatarColor')
      .sort({ position: 1, createdAt: 1 });

    res.status(200).json(tasks);
  } catch (error) {
    res.status(500).json({ error: 'Fetch tasks failed' });
  }
});

app.post('/api/projects/:projectId/tasks', authenticateToken, async (req, res) => {
  const { projectId } = req.params;
  const { title, description, priority, assigneeId, dueDate } = req.body;

  if (!title) return res.status(400).json({ error: 'Title is required' });

  try {
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Determine position (append to the end of todo list)
    const count = await Task.countDocuments({ project: projectId, status: 'todo' });

    const task = new Task({
      project: projectId,
      title,
      description,
      priority: priority || 'medium',
      assignee: assigneeId || null,
      dueDate: dueDate || null,
      position: count
    });
    await task.save();

    const populatedTask = await Task.findById(task._id).populate('assignee', 'username email avatarColor');

    // Notify project members
    broadcastToProject(projectId, {
      type: 'task_created',
      projectId,
      task: populatedTask
    });

    res.status(201).json(populatedTask);
  } catch (error) {
    res.status(500).json({ error: 'Create task failed' });
  }
});

app.put('/api/tasks/:taskId', authenticateToken, async (req, res) => {
  const { taskId } = req.params;
  const { title, description, status, priority, assignee, dueDate, position } = req.body;

  try {
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const project = await Project.findById(task.project);
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (title !== undefined) task.title = title;
    if (description !== undefined) task.description = description;
    if (status !== undefined) task.status = status;
    if (priority !== undefined) task.priority = priority;
    if (assignee !== undefined) task.assignee = assignee;
    if (dueDate !== undefined) task.dueDate = dueDate;
    if (position !== undefined) task.position = position;

    await task.save();

    const populatedTask = await Task.findById(taskId).populate('assignee', 'username email avatarColor');

    // Notify project members
    broadcastToProject(project._id.toString(), {
      type: 'task_updated',
      projectId: project._id.toString(),
      task: populatedTask
    });

    res.status(200).json(populatedTask);
  } catch (error) {
    res.status(500).json({ error: 'Update task failed' });
  }
});

app.delete('/api/tasks/:taskId', authenticateToken, async (req, res) => {
  const { taskId } = req.params;

  try {
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const project = await Project.findById(task.project);
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    await Task.findByIdAndDelete(taskId);

    // Notify project members
    broadcastToProject(project._id.toString(), {
      type: 'task_deleted',
      projectId: project._id.toString(),
      taskId
    });

    res.status(200).json({ message: 'Task deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Delete task failed' });
  }
});

// --- Comment Routes ---
app.get('/api/tasks/:taskId/comments', authenticateToken, async (req, res) => {
  const { taskId } = req.params;

  try {
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const project = await Project.findById(task.project);
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const comments = await Comment.find({ task: taskId })
      .populate('author', 'username avatarColor')
      .sort({ createdAt: 1 });

    res.status(200).json(comments);
  } catch (error) {
    res.status(500).json({ error: 'Fetch comments failed' });
  }
});

app.post('/api/tasks/:taskId/comments', authenticateToken, async (req, res) => {
  const { taskId } = req.params;
  const { content } = req.body;

  if (!content) return res.status(400).json({ error: 'Comment content is required' });

  try {
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const project = await Project.findById(task.project);
    if (project.owner.toString() !== req.user.id && !project.members.includes(req.user.id)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const comment = new Comment({
      task: taskId,
      author: req.user.id,
      content
    });
    await comment.save();

    const populatedComment = await Comment.findById(comment._id).populate('author', 'username avatarColor');

    // Notify project members
    broadcastToProject(project._id.toString(), {
      type: 'comment_created',
      projectId: project._id.toString(),
      taskId,
      comment: populatedComment
    });

    res.status(201).json(populatedComment);
  } catch (error) {
    res.status(500).json({ error: 'Add comment failed' });
  }
});

// Serve frontend SPA fallback for all unknown GET requests (enables modern client-side routing)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

// Connect to Database and start server
connectDB().then(() => {
  server.listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
  });
});
