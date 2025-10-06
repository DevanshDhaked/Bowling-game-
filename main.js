import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as CANNON from 'cannon-es';

// Game control variables
let gameLoopStarted = false;

// 1. Scene Setup
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcccccc); // Light grey background

// 2. Camera Setup
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(10, 10, 10); // Position the camera to look at the scene

// 3. Renderer Setup
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

// 4. Lighting
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6); // Soft white light
scene.add(ambientLight);

const directionalLight = new THREE.DirectionalLight(0xffffff, 1.0); // A stronger, directional light
directionalLight.position.set(5, 10, 7.5);
scene.add(directionalLight);

// Add these lines near your other variable definitions
let moveLeft = false;
let moveRight = false;

const powerSlider = document.getElementById('power-slider');

// Add this with your other variables like moveLeft and moveRight
let isBallInPlay = false;
// Auto-reset state variables
let ballLaunchTime = null; // timestamp when ball was launched
let maxAirTimeMs = 2000; // 2 seconds max airtime before auto-reset

// --- Scoring state ---
let preThrowStanding = 10; // number of pins standing before the throw, start with 10 for first throw
let currentFrameIndex = 0; // 0..9
let throwInFrame = 1; // 1 or 2
console.log('[debug] Game initialized: currentFrameIndex =', currentFrameIndex, 'throwInFrame =', throwInFrame);
const frames = Array.from({ length: 10 }, (_, index) => {
    if (index === 9) {
        // 10th frame can have a third throw
        return { throw1: null, throw2: null, throw3: null, frameScore: null };
    } else {
        return { throw1: null, throw2: null, frameScore: null };
    }
});

function countStandingPins() {
    let standing = 0;
    const worldUp = new THREE.Vector3(0, 1, 0);
    // Use consistent thresholds with isPinStanding function
    const uprightDotThreshold = 0.85; // Made consistent with isPinStanding
    const yDropThreshold = -0.6; // Made consistent with isPinStanding

    let totalPins = 0;
    let fallenPins = 0;
    let hiddenPins = 0;

    for (const obj of objectsToUpdate) {
        if (!obj.body || !obj.body.initialPosition) continue; // skip non-pins and invalid objects
        totalPins++;
        const b = obj.body;

        // Check if pin is hidden
        if (obj._hidden || (obj.mesh && !obj.mesh.visible)) {
            hiddenPins++;
            // Hidden pins are considered fallen - don't count as standing
            fallenPins++;
            continue;
        }

        // Convert cannon quaternion to THREE quaternion with safety check
        const q = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
        
        // Normalize quaternion to prevent invalid rotations
        q.normalize();
        
        // Rotate local up vector
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
        const dot = up.dot(worldUp);

        // Check vertical position relative to initial with safety check
        const initialY = b.initialPosition.y;
        const currentY = b.position.y;
        
        // Validate position values
        if (isNaN(currentY) || isNaN(initialY)) {
            console.warn('[debug] Invalid position values detected for pin', totalPins);
            fallenPins++;
            continue;
        }
        
        const yDiff = currentY - initialY; // negative if below initial

        // Pin considered standing if mostly upright and not significantly below initial height
        if (dot >= uprightDotThreshold && yDiff > yDropThreshold) {
            standing += 1;
        } else {
            fallenPins++;
        }
    }
    
    if (totalPins > 0) {
        console.log('[debug] Pin count: total =', totalPins, 'standing =', standing, 'fallen =', fallenPins, 'hidden =', hiddenPins);
    }
    
    // Safety check: ensure we have exactly 10 pins
    if (totalPins !== 10) {
        console.warn('[debug] WARNING: Expected 10 pins but found', totalPins);
    }
    
    return standing;
}

// --- Pin settle detection ---
// Configurable thresholds
const settleAngularVelThreshold = 0.5; // rad/s angular velocity considered 'still'
const settleStableMs = 800; // require this many ms of stability before scoring

let settleAccumulator = 0; // ms stable accumulated
let lastStanding = null;
let pendingScore = false;
let pendingBallReset = false;

// raw rolls storage for scoring
let rolls = [];
// Indicates a throw (ball launch) has started and we expect scoring when it settles
let throwLaunched = false;
// timestamp when pendingScore was set (ms) — used to avoid stuck pending state
let pendingScoreStartTime = null;

// UI references
const throwIndicator = document.getElementById('throw-indicator');

function updateThrowIndicator() {
    if (!throwIndicator) return;
    const frameNum = (currentFrameIndex < 10) ? (currentFrameIndex + 1) : '-';
    const throwNum = throwInFrame || '-';
    
    console.log('[debug] updateThrowIndicator: currentFrameIndex =', currentFrameIndex, 'throwInFrame =', throwInFrame, 'setting display: Frame', frameNum, 'Throw', throwNum);
    
    throwIndicator.textContent = `Frame: ${frameNum} | Throw: ${throwNum}`;
}

function pinsAreCalm() {
    // Enhanced pin settling detection with more consistent thresholds
    let totalPins = 0;
    let calmPins = 0;
    
    for (const obj of objectsToUpdate) {
        if (!obj.body || !obj.body.initialPosition) continue;
        totalPins++;
        
        const b = obj.body;
        const angVel = b.angularVelocity.length();
        const linVel = b.velocity.length();
        
        // Use consistent thresholds for better reliability
        const isAngularCalm = angVel <= settleAngularVelThreshold; // 0.5 rad/s
        const isLinearCalm = linVel <= 0.15; // Reduced from 0.2 for better detection
        
        if (isAngularCalm && isLinearCalm) {
            calmPins++;
        }
    }
    
    // Require at least 90% of pins to be calm (allows for minor physics jitter)
    const calmThreshold = Math.max(1, Math.floor(totalPins * 0.9));
    const isCalm = (calmPins >= calmThreshold);
    
    // Log when pins are not calm for debugging
    if (!isCalm && totalPins > 0) {
        console.log('[debug] pinsAreCalm: only', calmPins, 'of', totalPins, 'pins calm (need', calmThreshold, ')');
    }
    
    return isCalm;
}

function waitForSettleThenScore(nowMs, onSettled) {
    // Enhanced scoring with timeout fallback to ensure no throws are missed
    const standing = countStandingPins();
    console.log('[debug] waitForSettleThenScore: standing =', standing, 'preThrowStanding =', preThrowStanding, 'frame =', currentFrameIndex + 1);

    // Initialize start time for this scoring attempt
    if (!waitForSettleThenScore.startTime) {
        waitForSettleThenScore.startTime = performance.now();
    }

    const calm = pinsAreCalm();
    if (calm) {
        settleAccumulator += nowMs;
    } else {
        // not calm; reset accumulator
        settleAccumulator = 0;
    }

    // Calculate total wait time for timeout fallback
    const totalWaitTime = performance.now() - waitForSettleThenScore.startTime;

    // Two scoring triggers for better reliability:
    // 1. Normal settling: pins have been calm for required time
    const normalSettle = (settleAccumulator >= settleStableMs);
    
    // 2. Timeout fallback: force scoring after 3 seconds to prevent missed throws
    const timeoutTrigger = (totalWaitTime > 3000);

    // When either trigger fires, proceed with scoring
    if (normalSettle || timeoutTrigger) {
        let triggerReason = normalSettle ? 'normal settle' : 'timeout fallback';
        console.log('[debug] Scoring triggered by:', triggerReason, 'after', totalWaitTime, 'ms');
        
        // Clear the start time for next scoring attempt
        delete waitForSettleThenScore.startTime;
        
        // CRITICAL: Count standing pins RIGHT NOW before any hiding/resetting
        const currentStanding = countStandingPins();
        
        // Safety check: ensure preThrowStanding is valid
        let before = preThrowStanding;
        if (before === null || before === undefined || isNaN(before)) {
            console.warn('[debug] WARNING: preThrowStanding is invalid:', before, '- defaulting to 10');
            before = 10;
        }
        
        // Additional safety check: ensure currentStanding is valid
        if (isNaN(currentStanding) || currentStanding < 0 || currentStanding > 10) {
            console.warn('[debug] WARNING: currentStanding is invalid:', currentStanding, '- recounting...');
            // Force recount with small delay to ensure physics stability
            setTimeout(() => {
                const recounted = countStandingPins();
                console.log('[debug] Recounted pins:', recounted);
                if (recounted >= 0 && recounted <= 10) {
                    const knocked = Math.max(0, before - recounted);
                    console.log('[debug] CORRECTED SCORING: preThrowStanding =', before, 'recounted =', recounted, 'knocked =', knocked);
                    onSettled(knocked);
                } else {
                    // Ultimate fallback: use safe default
                    console.warn('[debug] FALLBACK SCORING: using safe calculation');
                    const fallbackKnocked = Math.max(0, Math.min(10, before - currentStanding));
                    onSettled(fallbackKnocked);
                }
            }, 100);
            return;
        }
        
        const knocked = Math.max(0, before - currentStanding);
        
        // Additional boundary check
        if (knocked < 0 || knocked > 10) {
            console.warn('[debug] WARNING: Invalid knocked count:', knocked, '- clamping to valid range');
            const clampedKnocked = Math.max(0, Math.min(10, knocked));
            console.log('[debug] CLAMPED SCORING: original =', knocked, 'clamped =', clampedKnocked);
            
            // reset accumulator and remember last standing
            settleAccumulator = 0;
            lastStanding = currentStanding;
            
            onSettled(clampedKnocked);
            return;
        }
        
        console.log('[debug] SCORING CALCULATION: preThrowStanding =', before, 'currentStanding =', currentStanding, 'knocked =', knocked);

        // reset accumulator and remember last standing
        settleAccumulator = 0;
        lastStanding = currentStanding;

        // invoke callback with number knocked down
        onSettled(knocked);
    }
}

function addRoll(pinsKnocked) {
    console.log('[debug] addRoll called with:', pinsKnocked, 'currentState: frame', currentFrameIndex + 1, 'throw', throwInFrame);
    
    // record into raw rolls
    rolls.push(pinsKnocked);

    // update frame displays
    if (currentFrameIndex < 9) {
        const frame = frames[currentFrameIndex];
        if (throwInFrame === 1) {
            if (pinsKnocked === 10) {
                frame.throw1 = 'X';
                frame.throw2 = '';
                currentFrameIndex += 1;
                throwInFrame = 1;
                console.log('[debug] Strike! Advanced to frame', currentFrameIndex + 1, 'throw', throwInFrame);
            } else {
                frame.throw1 = pinsKnocked;
                throwInFrame = 2;
                console.log('[debug] First throw recorded. Now frame', currentFrameIndex + 1, 'throw', throwInFrame);
            }
        } else {
            // second throw
            const first = typeof frame.throw1 === 'number' ? frame.throw1 : 0;
            if (first + pinsKnocked === 10) {
                frame.throw2 = '/';
            } else {
                frame.throw2 = pinsKnocked;
            }
            currentFrameIndex += 1;
            throwInFrame = 1;
            console.log('[debug] Second throw completed. Advanced to frame', currentFrameIndex + 1, 'throw', throwInFrame);
        }
    } else {
        // tenth frame
        const frame = frames[9];
        if (!frame.rolls) frame.rolls = [];
        frame.rolls.push(pinsKnocked);
        
        // set throw1
        frame.throw1 = frame.rolls[0] === 10 ? 'X' : frame.rolls[0];
        if (frame.rolls.length >= 2) {
            if (frame.rolls[0] === 10) {
                frame.throw2 = frame.rolls[1] === 10 ? 'X' : frame.rolls[1];
            } else {
                frame.throw2 = (frame.rolls[0] + frame.rolls[1] === 10) ? '/' : frame.rolls[1];
            }
        }
        if (frame.rolls.length === 3) {
            frame.throw3 = frame.rolls[2] === 10 ? 'X' : frame.rolls[2];
        }
        
        // determine if tenth frame finished - CORRECTED LOGIC
        let finished = false;
        if (frame.rolls.length === 3) {
            // Always finished after 3 throws
            finished = true;
        } else if (frame.rolls.length === 2) {
            // After 2 throws, check if we need a third throw
            const firstThrow = frame.rolls[0];
            const secondThrow = frame.rolls[1];
            
            // Need third throw if: first throw was strike OR first+second is spare
            const needThirdThrow = (firstThrow === 10) || (firstThrow + secondThrow === 10);
            finished = !needThirdThrow; // Finished if we DON'T need a third throw
        } else {
            // Only 1 throw so far, definitely not finished
            finished = false;
        }
        
        console.log('[debug] 10th frame completion check: rolls =', frame.rolls, 'finished =', finished);
        
        if (finished) {
            currentFrameIndex = 10;
            throwInFrame = 1;
        } else {
            // 10th frame not finished - manage throw state properly
            // Don't increment throwInFrame in 10th frame, use rolls.length instead
            throwInFrame = Math.min(frame.rolls.length + 1, 3); // Next throw (1, 2, or 3)
        }
        
        console.log('[debug] Tenth frame: rolls =', frame.rolls.length, 'finished =', finished, 'next throwInFrame =', throwInFrame);
    }

    calculateScores();
    updateScoreboardDOM();
    // Update throw indicator immediately after state change
    updateThrowIndicator();
    
    // we've recorded the roll — clear the launch flag so future resets won't try to score it again
    throwLaunched = false;
    console.log('[debug] Roll recorded:', pinsKnocked, 'newState: frame', currentFrameIndex + 1, 'throw', throwInFrame);
}

// Calculate cumulative scores for all frames
function calculateScores() {
    let rollIndex = 0;
    let totalScore = 0;

    for (let frameIndex = 0; frameIndex < 10; frameIndex++) {
        if (frameIndex < 9) {
            // Frames 1-9
            if (rollIndex >= rolls.length) break;
            
            if (rolls[rollIndex] === 10) {
                // Strike
                let frameScore = 10;
                if (rollIndex + 1 < rolls.length) frameScore += rolls[rollIndex + 1];
                if (rollIndex + 2 < rolls.length) frameScore += rolls[rollIndex + 2];
                frames[frameIndex].frameScore = frameScore;
                totalScore += frameScore;
                rollIndex += 1;
            } else {
                // Not a strike
                let frameScore = rolls[rollIndex];
                if (rollIndex + 1 < rolls.length) {
                    frameScore += rolls[rollIndex + 1];
                    if (frameScore === 10) {
                        // Spare
                        if (rollIndex + 2 < rolls.length) frameScore += rolls[rollIndex + 2];
                    }
                }
                frames[frameIndex].frameScore = frameScore;
                totalScore += frameScore;
                rollIndex += 2;
            }
        } else {
            // 10th frame
            let frameScore = 0;
            let rollsUsed = 0;
            
            if (rollIndex < rolls.length) {
                frameScore += rolls[rollIndex];
                rollsUsed++;
                
                if (rolls[rollIndex] === 10) {
                    // Strike in 10th frame - get 2 bonus rolls
                    if (rollIndex + 1 < rolls.length) {
                        frameScore += rolls[rollIndex + 1];
                        rollsUsed++;
                    }
                    if (rollIndex + 2 < rolls.length) {
                        frameScore += rolls[rollIndex + 2];
                        rollsUsed++;
                    }
                } else {
                    // Not a strike - check for spare
                    if (rollIndex + 1 < rolls.length) {
                        frameScore += rolls[rollIndex + 1];
                        rollsUsed++;
                        
                        if (rolls[rollIndex] + rolls[rollIndex + 1] === 10) {
                            // Spare - get 1 bonus roll
                            if (rollIndex + 2 < rolls.length) {
                                frameScore += rolls[rollIndex + 2];
                                rollsUsed++;
                            }
                        }
                    }
                }
            }
            
            frames[frameIndex].frameScore = frameScore;
            totalScore += frameScore;
        }
    }
}

// Update the scoreboard DOM with current frame data
function updateScoreboardDOM() {
    for (let i = 0; i < 10; i++) {
        const frame = frames[i];
        
        // Update frame total
        const totalEl = document.querySelector(`.frame-total[data-frame="${i + 1}"]`);
        if (totalEl) {
            totalEl.textContent = frame.frameScore !== null ? frame.frameScore : '-';
        }
        
        // Update throw displays
        const throw1El = document.querySelector(`.throw-1[data-frame="${i + 1}"]`);
        const throw2El = document.querySelector(`.throw-2[data-frame="${i + 1}"]`);
        const throw3El = document.querySelector(`.throw-3[data-frame="${i + 1}"]`);
        
        if (throw1El) {
            if (frame.throw1 !== null) {
                throw1El.textContent = frame.throw1;
            } else {
                throw1El.textContent = 'T1';
            }
        }
        
        if (throw2El) {
            if (frame.throw2 !== null) {
                throw2El.textContent = frame.throw2;
            } else {
                throw2El.textContent = 'T2';
            }
        }
        
        // Handle 10th frame third throw
        if (i === 9 && throw3El) { // 10th frame (index 9)
            // Show third throw if:
            // 1. First throw was a strike (frame.throw1 === 10), OR
            // 2. First two throws were a spare (frame.throw1 + frame.throw2 === 10)
            const needsThirdThrow = (frame.throw1 === 10) || 
                                   (frame.throw1 !== null && frame.throw2 !== null && frame.throw1 + frame.throw2 === 10);
            
            if (needsThirdThrow) {
                throw3El.style.display = 'block';
                if (frame.throw3 !== null) {
                    throw3El.textContent = frame.throw3;
                } else {
                    throw3El.textContent = 'T3';
                }
            } else {
                throw3El.style.display = 'none';
            }
        }
    }
    
    // Update total score
    const totalEl = document.getElementById('frames-total');
    if (totalEl) {
        const gameTotal = frames.reduce((sum, frame) => sum + (frame.frameScore || 0), 0);
        totalEl.textContent = gameTotal;
    }
    
    // Check if game is complete and show end game overlay
    checkGameCompletion();
}

function checkGameCompletion() {
    // Game is complete when currentFrameIndex is 10 (meaning we've moved past frame 9)
    if (currentFrameIndex >= 10) {
        showEndGameOverlay();
    }
}

function showEndGameOverlay() {
    // Calculate final total score
    const finalTotal = frames.reduce((sum, frame) => sum + (frame.frameScore || 0), 0);
    
    // Update the overlay with the final score
    const finalScoreEl = document.getElementById('final-score');
    if (finalScoreEl) {
        finalScoreEl.textContent = finalTotal;
    }
    
    // Show the overlay
    const overlay = document.getElementById('end-game-overlay');
    if (overlay) {
        overlay.style.display = 'flex';
    }
    
    console.log('[debug] Game completed! Final score:', finalTotal);
}


// This setup code is missing
const physicsWorld = new CANNON.World({
    gravity: new CANNON.Vec3(0, -9.82, 0),
});

// This line is missing
const objectsToUpdate = [];

// 5. Create the Platform
const textureLoader = new THREE.TextureLoader();
const woodTexture = textureLoader.load('textures/wood_texture.jpg');

// Configure the texture to repeat
woodTexture.wrapS = THREE.RepeatWrapping; // Repeat horizontally
woodTexture.wrapT = THREE.RepeatWrapping; // Repeat vertically
woodTexture.repeat.set(4, 14); // Repeat 4 times on width, 14 times on depth

const platformGeometry = new THREE.BoxGeometry(20, 1, 70);
// UPDATED: Use the 'map' property to apply the texture instead of 'color'
const platformMaterial = new THREE.MeshStandardMaterial({ map: woodTexture }); 
const platform = new THREE.Mesh(platformGeometry, platformMaterial);
platform.position.y = 1;
platform.position.z = -20;
scene.add(platform);

// The physics body code remains the same
const platformShape = new CANNON.Box(new CANNON.Vec3(10, 0.5, 35));
const platformBody = new CANNON.Body({
    mass: 0,
    shape: platformShape,
    position: new CANNON.Vec3(platform.position.x, platform.position.y, platform.position.z),
});
physicsWorld.addBody(platformBody);

// Pin model properties (adjusted for GLTF model)
const pinHeight = 3;
const pinRadius = 0.4;

// Define the X and Z positions for the 10 pins in a triangle.
const pinPositions = [
    // Back row (4 pins)
    { x: -3, z: -45 }, { x: -1, z: -45 }, { x: 1, z: -45 }, { x: 3, z: -45 },
    // Third row (3 pins)
    { x: -2, z: -43 }, { x: 0, z: -43 }, { x: 2, z: -43 },
    // Second row (2 pins)
    { x: -1, z: -41 }, { x: 1, z: -41 },
    // Front row (1 pin)
    { x: 0, z: -39 },
];

const platformTopY = platform.position.y + 0.5; // Top of our platform
const pinPosY = platformTopY + (pinHeight / 2); // Place the center of the pin correctly

// Simplified: directly create cylinder pins (removed GLTF model usage)
function createPins() {
    console.log('[debug] Creating cylinder pins...');
    const pinGeometry = new THREE.CylinderGeometry(pinRadius * 0.9, pinRadius * 1.05, pinHeight, 16); // slight taper
    const pinMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });

    pinPositions.forEach((pos, index) => {
        const pin = new THREE.Mesh(pinGeometry, pinMaterial);
        pin.castShadow = true;
        pin.receiveShadow = true;
        pin.position.set(pos.x, pinPosY, pos.z);
        scene.add(pin);

        const pinBody = new CANNON.Body({
            mass: 1,
            shape: new CANNON.Cylinder(pinRadius, pinRadius, pinHeight, 16),
            position: new CANNON.Vec3(pos.x, pinPosY + 0.01, pos.z), // small lift to avoid initial penetration
            linearDamping: 0.02,
            angularDamping: 0.25,
            allowSleep: true,
            sleepTimeLimit: 1,
            sleepSpeedLimit: 0.15
        });
        pinBody.initialPosition = new CANNON.Vec3(pos.x, pinPosY, pos.z);
        physicsWorld.addBody(pinBody);

        objectsToUpdate.push({ mesh: pin, body: pinBody, isPin: true });
        console.log('[debug] Created cylinder pin', index + 1, 'at', pos);
    });
}

function resetPins() {
    objectsToUpdate.forEach(obj => {
        // Check if the object is a pin by seeing if it has an initialPosition
        if (obj.body.initialPosition) {
            // Reset position and orientation
            obj.body.position.copy(obj.body.initialPosition);
            obj.body.quaternion.setFromEuler(0, 0, 0);
            
            // Reset velocity
            obj.body.velocity.set(0, 0, 0);
            obj.body.angularVelocity.set(0, 0, 0);
            
            // Ensure pin is visible and participating in physics again
            if (obj.mesh) obj.mesh.visible = true;
            obj.body.collisionResponse = true;
            obj.body.type = CANNON.Body.DYNAMIC; // Ensure pins are dynamic for physics
            obj._hidden = false;
        }
    });
}

function positionBallStart() {
    // place ball at starting spot and clear motion
    isBallInPlay = false;
    ballBody.position.set(0, platformTopY + ballRadius, 10);
    ballBody.velocity.set(0, 0, 0);
    ballBody.angularVelocity.set(0, 0, 0);
    
    // Clear airtime tracking
    ballLaunchTime = null;
    
    // For the 10th frame, we need to handle hiding pins differently
    if (currentFrameIndex === 9) {
        // 10th frame logic - don't hide pins here as the auto-reset logic handles it
        console.log('[debug] Ball repositioned for 10th frame - pin visibility controlled by auto-reset logic');
    } else {
        // Regular frames 1-9
        if (throwInFrame === 1) {
            console.log('[debug] Ball repositioned for throw 1 - hiding any fallen pins from previous frame');
            forceHideFallenPins();
        } else {
            console.log('[debug] Ball repositioned for throw 2 - keeping current pin visibility state');
        }
    }
    
    // Update throw indicator immediately after ball reset - this is when user sees the new throw state
    console.log('[debug] Ball reset complete - updating throw indicator for frame:', currentFrameIndex + 1, 'throw:', throwInFrame);
    updateThrowIndicator();
}

function isPinStanding(obj) {
    if (!obj || !obj.body || !obj.body.initialPosition) return false;
    
    const b = obj.body;
    
    // Safety check for valid quaternion
    if (isNaN(b.quaternion.x) || isNaN(b.quaternion.y) || isNaN(b.quaternion.z) || isNaN(b.quaternion.w)) {
        console.warn('[debug] Invalid quaternion detected for pin');
        return false;
    }
    
    const q = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    
    // Normalize to prevent invalid calculations
    q.normalize();
    
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const dot = up.dot(new THREE.Vector3(0, 1, 0));
    const uprightDotThreshold = 0.85; // Made more lenient from 0.94 to 0.85
    const yDropThreshold = -0.6; // Made more lenient from -0.4 to -0.6
    
    // Safety check for valid positions
    if (isNaN(b.position.y) || isNaN(b.initialPosition.y)) {
        console.warn('[debug] Invalid position detected for pin');
        return false;
    }
    
    const initialY = b.initialPosition.y;
    const yDiff = b.position.y - initialY;
    
    const isUpright = dot >= uprightDotThreshold;
    const hasntFallenTooFar = yDiff > yDropThreshold;
    const isStanding = isUpright && hasntFallenTooFar;
    
    return isStanding;
}

function hideFallenPins() {
    console.log('[debug] hideFallenPins starting - checking all pins...');
    
    let hiddenCount = 0;
    let totalPins = 0;
    
    for (const obj of objectsToUpdate) {
        if (!obj.body.initialPosition) continue; // skip non-pins
        totalPins++;
        
        const isStanding = isPinStanding(obj);
        const pinNum = totalPins;
        const yPos = obj.body.position.y.toFixed(2);
        const yDiff = (obj.body.position.y - obj.body.initialPosition.y).toFixed(2);
        
        console.log('[debug] Pin', pinNum, '- standing:', isStanding, 'y-pos:', yPos, 'y-diff:', yDiff);
        
        if (!isStanding) {
            // hide and disable collisions so second throw sees only standing pins
            if (obj.mesh) {
                obj.mesh.visible = false;
                console.log('[debug] Pin', pinNum, 'hidden (mesh.visible = false)');
            }
            obj.body.collisionResponse = false;
            obj._hidden = true;
            // Stop all physics on fallen pins
            obj.body.velocity.set(0,0,0);
            obj.body.angularVelocity.set(0,0,0);
            obj.body.type = CANNON.Body.KINEMATIC; // Make it kinematic so it doesn't move
            hiddenCount++;
        } else {
            // Ensure standing pins are visible and active
            if (obj.mesh) obj.mesh.visible = true;
            obj.body.collisionResponse = true;
            obj._hidden = false;
            obj.body.type = CANNON.Body.DYNAMIC;
        }
    }
    
    console.log('[debug] hideFallenPins completed: hidden', hiddenCount, 'out of', totalPins, 'pins');
}

// Immediately hide fallen pins when ball resets during a frame (faster visual feedback)
function immediateHideFallenPinsIfMidFrame() {
    // If we're in frames 1-9 and a throw was launched, hide fallen pins immediately
    // This gives faster visual feedback regardless of scoring state
    if (currentFrameIndex < 9 && throwLaunched) {
        console.log('[debug] Ball reset after throw - immediately hiding fallen pins (frame:', currentFrameIndex + 1, 'throw:', throwInFrame, ')');
        hideFallenPins();
    } else if (throwInFrame === 2 && currentFrameIndex < 10) {
        console.log('[debug] Mid-frame ball reset - immediately hiding fallen pins');
        hideFallenPins();
    }
}

// Force hide fallen pins immediately (for faster visual feedback on any reset)
function forceHideFallenPins() {
    console.log('[debug] Force hiding fallen pins immediately');
    hideFallenPins();
}




// NEW keyup listener for stopping movement
window.addEventListener('keyup', (event) => {
    if (event.key === 'a' || event.key === 'ArrowLeft') {
        moveLeft = false;
    } else if (event.key === 'd' || event.key === 'ArrowRight') {
        moveRight = false;
    }
});


// This code assumes you have a 'scene' variable and have calculated
// 'platformTopY' (the y-coordinate of the platform's top surface).

// 1. Define the material for the line (e.g., a solid red color).
const lineMaterial = new THREE.LineBasicMaterial({ color: 0xff0000 });

// 2. Define the points (vertices) of the line.
const points = [];
const platformWidth = 15; // The width of your platform
points.push(new THREE.Vector3(-platformWidth / 2, 0, 0)); // Start point (left side)
points.push(new THREE.Vector3(platformWidth / 2, 0, 0));  // End point (right side)

// 3. Create the geometry from the points.
const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);

// 4. Create the final Line object.
const foulLine = new THREE.Line(lineGeometry, lineMaterial);

// 5. Position the line on the platform.
// 'platformTopY' should be the y-level of your platform's top.
// We add 0.01 to prevent it from glitching with the platform surface.
foulLine.position.set(0, platformTopY + 0.01, 4); 
scene.add(foulLine);

// This code requires 'scene', 'physicsWorld', 'platformTopY', 
// and the 'objectsToUpdate' array to be defined first.

// Define the ball's properties
const ballRadius = 1;

// Create the visual ball (THREE.Mesh)
const ballGeometry = new THREE.SphereGeometry(ballRadius, 32, 32);
const ballMaterial = new THREE.MeshStandardMaterial({ color: 0x2222ff, roughness: 0.1 });
const ballMesh = new THREE.Mesh(ballGeometry, ballMaterial);
scene.add(ballMesh);

// Create the physics body (CANNON.Body)
const ballShape = new CANNON.Sphere(ballRadius);
let ballBody = new CANNON.Body({
    mass: 10, // The ball is heavier than the pins
    shape: ballShape,
});
physicsWorld.addBody(ballBody);

// Link the visual mesh to the physics body for animation updates
objectsToUpdate.push({ mesh: ballMesh, body: ballBody });

// Function to recreate the ball body (for aggressive reset when physics gets stuck)
function recreateBallBody() {
    // Remove old ball body from physics world
    if (ballBody) {
        physicsWorld.removeBody(ballBody);
    }
    
    // Remove old ball from objectsToUpdate array
    const ballIndex = objectsToUpdate.findIndex(obj => obj.mesh === ballMesh);
    if (ballIndex !== -1) {
        objectsToUpdate.splice(ballIndex, 1);
    }
    
    // Create new physics body
    ballBody = new CANNON.Body({
        mass: 10,
        shape: ballShape,
    });
    
    physicsWorld.addBody(ballBody);
    
    // Re-add to objectsToUpdate
    objectsToUpdate.push({ mesh: ballMesh, body: ballBody });
    
    console.log('[debug] Ball body recreated');
    return ballBody;
}

// Function to reset the ball to its starting position
// Update your resetBall function
function resetBall(score = false) {
    console.log('[debug] resetBall called with score =', score, 'throwLaunched =', throwLaunched, 'pendingScore =', pendingScore);
    // If score==true, defer repositioning of the ball until pins are handled
    if (score) {
        if (throwLaunched && !pendingScore) {
            console.log('[debug] Starting score process: setting pendingScore = true');
            pendingScore = true;
            pendingBallReset = true;
            pendingScoreStartTime = performance.now();
        } else {
            // No launch was recorded — just position immediately
            // Only reset pins if appropriate for the current throw
            console.log('[debug] resetBall called with score=true but no throwLaunched');
            
            if (throwInFrame === 1 && currentFrameIndex < 9) {
                // First throw in frames 1-9: don't reset pins, just reposition ball
                console.log('[debug] First throw reset - only repositioning ball');
                positionBallStart();
            } else {
                // Second throw or 10th frame: reset pins
                console.log('[debug] Second throw or 10th frame reset - resetting pins and ball');
                resetPins();
                positionBallStart();
            }
            pendingBallReset = false;
        }
    } else {
        // immediate reposition (non-scoring reset)
        positionBallStart();
        pendingBallReset = false;
        
        // If we're waiting for the second throw, immediately hide fallen pins for faster feedback
        if (throwInFrame === 2 && currentFrameIndex < 10) {
            console.log('[debug] Immediate reset during second throw - hiding fallen pins');
            hideFallenPins();
        }
    }
}

// Call the function once to place the ball at the start
resetBall();


window.addEventListener('keydown', (event) => {
    // Handle movement keys
    if (event.key === 'a' || event.key === 'ArrowLeft') {
        moveLeft = true;
    } else if (event.key === 'd' || event.key === 'ArrowRight') {
        moveRight = true;
    }

    // Handle launch key (Spacebar) - ONLY ONE of these blocks
    // Inside the keydown listener...
if (event.code === 'Space' && !isBallInPlay) {
    const powerValue = parseFloat(powerSlider.value);
    const impulseStrength = powerValue * 5;
    ballBody.applyImpulse(new CANNON.Vec3(0, 0, -impulseStrength));
    isBallInPlay = true;
    throwLaunched = true;
    
    // Record launch time for airtime tracking
    ballLaunchTime = performance.now();

    // Store how many pins are standing before the throw with enhanced validation
    if (throwInFrame === 1) {
        // For first throw, count current standing pins (same for all frames)
        const pinCount = countStandingPins();
        preThrowStanding = pinCount;
        console.log('[debug] First throw launched - frame =', currentFrameIndex + 1, 'preThrowStanding =', preThrowStanding);
        
        // Safety check for first throw
        if (preThrowStanding < 0 || preThrowStanding > 10) {
            console.warn('[debug] WARNING: Invalid pin count for first throw:', preThrowStanding, '- defaulting to 10');
            preThrowStanding = 10;
        }
    } else {
        // For second/third throw, count current standing pins (same logic for all frames)
        const pinCount = countStandingPins();
        preThrowStanding = pinCount;
        console.log('[debug] Second/third throw launched - frame =', currentFrameIndex + 1, 'throw =', throwInFrame, 'preThrowStanding =', preThrowStanding);
        
        // Safety check for second/third throw
        if (preThrowStanding === null || preThrowStanding === undefined || isNaN(preThrowStanding)) {
            console.warn('[debug] WARNING: preThrowStanding not properly set for throw', throwInFrame, '- defaulting to current count');
            preThrowStanding = pinCount;
        }
    }
    
    console.log('[debug] Ball launched - starting airtime/settling detection');
}

    // Note: manual 'r' reset removed — resets happen automatically on timeout/fall
});

// This line is missing
const clock = new THREE.Clock();


// 7. Controls
// Allows you to move the camera with the mouse
const controls = new OrbitControls(camera, renderer.domElement);
//controls.enableDamping = true; // Adds a smooth, coasting effect
//controls.dampingFactor = 0.05;

// 8. Animation Loop
// UPDATED Animation Loop with movement logic
// Update your animate function
function animate() {
    requestAnimationFrame(animate);

    const deltaTime = clock.getDelta();
    
    // UPDATED: Only allow movement if the ball is NOT in play
    if (!isBallInPlay) {
        const moveSpeed = 0.05;
        const xLimit = 9.5; 

        if (moveLeft && ballBody.position.x > -xLimit) {
            ballBody.position.x -= moveSpeed;
        }
        if (moveRight && ballBody.position.x < xLimit) {
            ballBody.position.x += moveSpeed;
        }
    }

    // Fall-detection: if ball is in play and falling fast for continuous time, auto-reset
    // We'll track a small accumulator (in milliseconds)
    if (isBallInPlay) {
        // threshold vertical speed to consider as 'falling' - made much more conservative
        const fallSpeedThreshold = -5.0; // increased from -2.0 to -5.0 - only for serious falls
        const fallAccumThreshold = 3000; // increased from 2000ms to 3000ms - more time before reset
        // We'll use a property on ballBody to store accumulation
        if (!ballBody._fallAccum) ballBody._fallAccum = 0;
        
        // Only consider it falling if it's also below the platform level
        const isFallingOffLane = ballBody.velocity.y < fallSpeedThreshold && ballBody.position.y < (platformTopY - 1);
        
        if (isFallingOffLane) {
            ballBody._fallAccum += deltaTime * 1000; // ms
            console.log('[debug] Ball falling off lane: y velocity =', ballBody.velocity.y.toFixed(2), 'position.y =', ballBody.position.y.toFixed(2), 'accum =', ballBody._fallAccum.toFixed(0));
        } else {
            ballBody._fallAccum = 0;
        }
        // if falling for 3000 ms (3s), reset
        if (ballBody._fallAccum >= fallAccumThreshold) {
            console.log('[debug] Ball fall accumulation exceeded', ballBody._fallAccum, 'y=', ballBody.position.y, 'z=', ballBody.position.z);
            // Immediately hide fallen pins for faster visual feedback
            forceHideFallenPins();
            // attempt a robust reset: request scoring flow and also force visual reposition if clearly off-lane
            resetBall(true);
            // If ball is far away or below the platform, recreate ball body for a clean reset
            if (ballBody.position.y < platformTopY - 2 || Math.abs(ballBody.position.z) > 60) {
                console.log('[debug] Ball far from lane — recreating ball body');
                recreateBallBody();
                positionBallStart();
            }
            ballBody._fallAccum = 0;
        }
    }

    physicsWorld.step(1 / 60, deltaTime, 3);

    for (const object of objectsToUpdate) {
        if (!object.body) continue;
        // Basic follow: mesh copies physics body transform
        object.mesh.position.copy(object.body.position);
        object.mesh.quaternion.copy(object.body.quaternion);
        // Prevent minor sinking below platform
        if (object.isPin && object.body.position.y < platformTopY) {
            object.body.position.y = platformTopY;
            if (object.body.velocity.y < 0) object.body.velocity.y = 0;
        }
    }

    // Auto-reset logic: check airtime and physics settling - IMPROVED to be more conservative
    if (isBallInPlay && ballLaunchTime) {
        const currentTime = performance.now();
        const airTimeMs = currentTime - ballLaunchTime;
        
        // Check if ball has been airborne too long (5+ seconds) - increased from 2s
        if (airTimeMs >= 5000) {
            console.log('[debug] Ball airtime exceeded', airTimeMs, 'ms - auto-resetting');
            // Only trigger scoring if we haven't already started the scoring process
            if (throwLaunched && !pendingScore) {
                resetBall(true); // Trigger scoring
            } else {
                // Just reset position without scoring
                forceHideFallenPins();
                positionBallStart();
            }
            ballLaunchTime = null;
        }
        
        // Only check for settling after ball has had time to reach pins AND interact
        else if (airTimeMs > 3000) { // Increased from 1 second to 3 seconds
            const ballIsCalm = ballBody.velocity.length() < 0.05 && ballBody.angularVelocity.length() < 0.05;
            
            // Additional check: only reset if ball has traveled far enough to potentially hit pins
            const ballHasReachedPins = ballBody.position.z < -30; // pins are around z=-40
            
            if (ballIsCalm && pinsAreCalm() && ballHasReachedPins) {
                console.log('[debug] Ball and pins settled naturally after', airTimeMs, 'ms - auto-resetting');
                // Only trigger scoring if we haven't already started the scoring process
                if (throwLaunched && !pendingScore) {
                    resetBall(true); // Trigger scoring
                } else {
                    // Just reset position without scoring
                    forceHideFallenPins();
                    positionBallStart();
                }
                ballLaunchTime = null;
            }
        }
    }

    controls.update();
    renderer.render(scene, camera);

    // update throw indicator UI
    updateThrowIndicator();

    // If we're waiting to score after a throw, poll for settle and then score
    // Safety: if pendingScore is stuck for too long, force a reset to avoid unintended auto-rolls
    if (pendingScore && pendingScoreStartTime) {
        const stuckMs = performance.now() - pendingScoreStartTime;
        const pendingTimeout = 10000; // 10s
        if (stuckMs > pendingTimeout) {
            console.warn('[debug] pendingScore stuck for', stuckMs, 'ms — forcing reset');
            pendingScore = false;
            pendingBallReset = false;
            pendingScoreStartTime = null;
            
            // Don't reset pins during first throw - just reposition ball
            if (throwInFrame === 1 && currentFrameIndex < 9) {
                console.log('[debug] Timeout during first throw - only repositioning ball');
                positionBallStart();
            } else {
                // Only reset pins if it's second throw or 10th frame
                console.log('[debug] Timeout during second throw or 10th frame - resetting pins');
                resetPins();
                recreateBallBody();
                positionBallStart();
            }
            throwLaunched = false;
        }
    }

    if (pendingScore) {
        // pass ms since last frame
        waitForSettleThenScore(deltaTime * 1000, (knocked) => {
            // Determine throw context before scoring
            const frameBefore = currentFrameIndex;
            const rollsBefore = frameBefore === 9 ? (frames[9].rolls ? frames[9].rolls.length : 0) : 0;
            
            // For 10th frame, determine which throw this was based on rolls count
            let wasFirstThrow, wasSecondThrow, wasThirdThrow;
            if (frameBefore === 9) {
                wasFirstThrow = rollsBefore === 0;
                wasSecondThrow = rollsBefore === 1;
                wasThirdThrow = rollsBefore === 2;
            } else {
                wasFirstThrow = (throwInFrame === 1);
                wasSecondThrow = (throwInFrame === 2);
                wasThirdThrow = false;
            }
            
            console.log('[debug] Throw context: frame =', frameBefore + 1, 'wasFirst =', wasFirstThrow, 'wasSecond =', wasSecondThrow, 'wasThird =', wasThirdThrow);

            // record the roll (this updates currentFrameIndex and throwInFrame)
            addRoll(knocked);

            // Determine if the frame advanced (frame completed)
            const frameCompleted = (currentFrameIndex > frameBefore);
            console.log('[debug] Frame completion check: frameBefore =', frameBefore, 'currentFrameIndex =', currentFrameIndex, 'frameCompleted =', frameCompleted);

            if (frameBefore === 9) {
                // 10th frame - treat exactly like other frames, just with potential for 3 throws
                console.log('[debug] 10TH FRAME SCORING: knocked =', knocked, 'wasFirst =', wasFirstThrow, 'wasSecond =', wasSecondThrow, 'wasThird =', wasThirdThrow);
                
                if (frameCompleted) {
                    // Frame finished -> game over
                    console.log('[debug] 10th frame completed - game over');
                    resetPins();
                    positionBallStart();
                    pendingBallReset = false;
                } else {
                    // Frame not finished - handle like any other frame
                    if (wasFirstThrow) {
                        console.log('[debug] 10th frame first throw: knocked =', knocked);
                        if (knocked === 10) {
                            // Strike -> reset pins for second throw (like other frames)
                            console.log('[debug] 10th frame STRIKE - resetting pins for second throw');
                            resetPins();
                            positionBallStart();
                            pendingBallReset = false;
                        } else {
                            // Partial first throw -> hide fallen pins for second throw (like other frames)
                            console.log('[debug] 10th frame partial first throw - hiding fallen pins');
                            hideFallenPins();
                            positionBallStart();
                            pendingBallReset = false;
                        }
                    } else if (wasSecondThrow) {
                        console.log('[debug] 10th frame second throw: knocked =', knocked);
                        // Check if we need to reset pins for third throw
                        const firstThrowPins = frames[9].rolls[0];
                        const isSpare = (firstThrowPins + knocked === 10);
                        const wasFirstThrowStrike = (firstThrowPins === 10);
                        
                        if (isSpare || wasFirstThrowStrike) {
                            // Spare or strike -> reset pins for third throw
                            console.log('[debug] 10th frame spare/strike - resetting pins for third throw');
                            resetPins();
                            positionBallStart();
                            pendingBallReset = false;
                        } else {
                            // No spare -> game complete
                            console.log('[debug] 10th frame no spare - game complete');
                            positionBallStart();
                            pendingBallReset = false;
                        }
                    } else if (wasThirdThrow) {
                        // Third throw complete -> game over
                        console.log('[debug] 10th frame third throw complete - game over');
                        positionBallStart();
                        pendingBallReset = false;
                    }
                }
            } else {
                // Frames 1-9
                if (wasFirstThrow) {
                    if (knocked === 10) {
                        // Strike on first throw -> frame complete -> reset pins and ready ball
                        resetPins();
                        positionBallStart();
                        pendingBallReset = false;
                        // Set preThrowStanding for next frame
                        preThrowStanding = 10;
                    } else {
                        // First throw, not strike -> ONLY hide fallen pins, don't reset them
                        // Set preThrowStanding for second throw (remaining standing pins)
                        const remainingPins = countStandingPins();
                        preThrowStanding = remainingPins;
                        console.log('[debug] After first throw, setting preThrowStanding to:', remainingPins, 'for second throw');
                        
                        // Hide the fallen pins for visual clarity but keep standing pins in place
                        hideFallenPins();
                        
                        // Position ball for second throw but DON'T reset pins
                        positionBallStart();
                        pendingBallReset = false;
                    }
                } else {
                    // Second throw -> frame complete -> NOW reset ALL pins and ready ball
                    console.log('[debug] Second throw complete - resetting pins and advancing to next frame');
                    resetPins();
                    positionBallStart();
                    pendingBallReset = false;
                    // Set preThrowStanding for next frame
                    preThrowStanding = 10;
                    console.log('[debug] Advancing to frame', currentFrameIndex + 1, '- preThrowStanding reset to 10');
                }
            }

            // If a pendingBallReset was requested and the frame advanced, ensure we position the ball
            if (pendingBallReset && currentFrameIndex >= frameBefore + 1) {
                positionBallStart();
                pendingBallReset = false;
            }

            pendingScore = false;
        });
    }

}

// Initialize game state
console.log('[debug] Initializing game state');
// Create pins (cylinder version)
createPins();
// Position ball and update UI
positionBallStart();
updateThrowIndicator();

// Start loop if not started
if (!gameLoopStarted) {
    gameLoopStarted = true;
    animate();
}