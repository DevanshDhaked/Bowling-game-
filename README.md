# 🎳 Bowling Game

A 3D bowling game built with Three.js and Cannon.js physics engine, featuring realistic bowling mechanics and scoring.

## 🚀 How to Run

**⚠️ IMPORTANT: This game MUST be run through a local web server!**

### Why You Need a Server

This game uses ES6 modules and requires HTTP protocol to work properly. Simply double-clicking `index.html` **will not work** due to:
- Browser CORS (Cross-Origin Resource Sharing) security policies
- ES6 module import restrictions on `file://` protocol
- Import map functionality that requires HTTP/HTTPS

### Running with VS Code Live Server (Recommended)

1. Install the "Live Server" extension in VS Code
2. Right-click on `index.html`
3. Select **"Open with Live Server"**
4. The game will open in your default browser at `http://localhost:5500` (or similar)

### Alternative: Python HTTP Server

If you have Python installed:

```powershell
# Navigate to the game folder
cd "path\to\Q_7"

# Start the server
python -m http.server 8000
```

Then open your browser to: `http://localhost:8000/index.html`

### Alternative: Node.js HTTP Server

If you have Node.js installed:

```powershell
# Navigate to the game folder
cd "path\to\Q_7"

# Start the server (installs if needed)
npx http-server -p 8000
```

Then open your browser to: `http://localhost:8000/index.html`

## 🎮 Game Controls

| Control | Action |
|---------|--------|
| **Left Arrow** or **A** | Move ball left |
| **Right Arrow** or **D** | Move ball right |
| **Spacebar** | Throw the ball |
| **Mouse** | Look around the scene |
| **Power Slider** | Adjust throw power (bottom-right) |

## 📋 Bowling Rules

### Basic Rules

- **10 Frames**: A complete game consists of 10 frames
- **2 Throws per Frame**: You get 2 chances to knock down all 10 pins (except in the 10th frame)
- **Goal**: Knock down all 10 pins to maximize your score

### Scoring System

#### Strike (X)
- Knock down all 10 pins on the **first throw**
- Score: **10 + next 2 throws**
- Frame ends immediately, move to next frame

#### Spare (/)
- Knock down all 10 pins using **both throws**
- Score: **10 + next 1 throw**

#### Open Frame
- Fail to knock down all pins in 2 throws
- Score: **Total pins knocked down**

### Special 10th Frame Rules

The 10th frame has special bonus rules:

- **If you get a Strike**: You get **2 bonus throws**
- **If you get a Spare**: You get **1 bonus throw**
- **If neither**: Frame ends after 2 throws
- Maximum of 3 throws in the 10th frame

### Maximum Score

- **Perfect Game**: 300 points (12 consecutive strikes)

## 🎯 Gameplay Tips

1. **Wait for Scoring**: Always wait for the previous throw to be scored before throwing again (watch the frame indicator)
2. **Adjust Power**: Use the power slider to control throw strength
3. **Aim Carefully**: Position the ball left or right before throwing for better pin impact
4. **Watch Physics**: Pins settle after 0.8 seconds of being stationary

## 🎨 Game Features

- ✅ Realistic 3D graphics using Three.js
- ✅ Physics-based pin and ball interactions (Cannon.js)
- ✅ Accurate bowling scoring system
- ✅ Visual scoreboard with frame-by-frame breakdown
- ✅ Strike and spare detection
- ✅ 10th frame bonus throws
- ✅ Auto-reset after each throw
- ✅ Game over screen with final score

## 📁 Project Structure

```
Q_7/
├── index.html          # Main HTML file
├── main.js             # Game logic (requires Live Server)
├── main-cdn.js         # Alternative with full CDN URLs
├── style.css           # Styles (currently empty)
├── textures/
│   └── wood_texture.jpg  # Platform texture
└── README.md           # This file
```

## 🛠️ Technologies Used

- **Three.js** (v0.160.0) - 3D rendering
- **Cannon.js** (v0.20.0) - Physics engine
- **HTML5/CSS3** - Structure and styling
- **ES6 Modules** - Modern JavaScript

## ⚠️ Troubleshooting

### Game doesn't load when opening index.html directly
**Solution**: Use Live Server or a local HTTP server (see instructions above)

### Console shows "Failed to resolve module specifier"
**Solution**: Make sure you're running through a web server, not opening the file directly

### Textures don't load
**Solution**: Ensure you're using HTTP protocol and the `textures/` folder exists

### Scoring seems stuck
**Solution**: Wait for pins to settle completely (red warning message will disappear)

## 📝 Game States

The game tracks:
- Current frame (1-10)
- Current throw (1-2, or 1-3 in 10th frame)
- Pins standing before each throw
- Individual throw results
- Cumulative scores per frame
- Total game score

## 🎓 Assignment Info

This is a 3D bowling game created for an assignment demonstrating:
- 3D graphics programming
- Physics simulation
- Game logic implementation
- Score calculation algorithms
- User interaction handling

---

**Enjoy the game! 🎳**
