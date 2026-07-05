document.addEventListener('DOMContentLoaded', () => {

    // --- CONFIGURATION ---
    const LOGGING_INTERVAL_MS = 1000; // 1 Second (Updated from 10 seconds)
    const FALL_DETECTION_DURATION = 2000; // 2 seconds for fall detection

    // --- 1. Application State ---
    const state = {
        currentRoom: 'Unknown',
        appState: 'nonfall', // sit, nonfall, lying
        characterPos: { x: 380, y: 230 },
        isDragging: false,
        lastMovementTime: Date.now(),
        fallDetectorActive: false,
        fallDetected: false
    };

    // DOM Elements
    const character = document.getElementById('character');
    const floorPlan = document.getElementById('floor-plan');
    const bedroom = document.getElementById('bedroom');
    const livingRoom = document.getElementById('living-room');
    const signalOutput = document.getElementById('signal-output');
    const imagePreview = document.getElementById('image-preview');
    const statusBadge = document.getElementById('status-indicator');
    const blinkIndicator = document.getElementById('blink-indicator');
    const detectionIndicator = document.getElementById('detection-indicator');
    const fallDetectionBtn = document.getElementById('btn-fall-detection');

    // --- 2. Drag and Drop Logic ---
    let offset = { x: 0, y: 0 };

    // Update the startDrag function to prevent dragging when in lying state
    function startDrag(e) {
        // Prevent dragging when person is in lying state
        if (state.appState === 'lying') {
            e.preventDefault();
            // Show visual feedback
            character.style.cursor = 'not-allowed';
            // Brief animation to indicate cannot move
            character.style.transform = 'scale(1.05)';
            setTimeout(() => {
                character.style.transform = 'scale(1)';
            }, 200);
            return;
        }

        e.preventDefault();
        state.isDragging = true;

        const clientX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
        const clientY = e.type.includes('touch') ? e.touches[0].clientY : e.clientY;

        const rect = character.getBoundingClientRect();
        offset.x = clientX - rect.left;
        offset.y = clientY - rect.top;

        character.style.cursor = 'grabbing';
    }

    // Update the drag function to immediately exit if in lying state
    function drag(e) {
        // If in lying state, don't allow dragging
        if (state.appState === 'lying') {
            return;
        }

        if (!state.isDragging) return;
        e.preventDefault();

        const clientX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
        const clientY = e.type.includes('touch') ? e.touches[0].clientY : e.clientY;

        const floorRect = floorPlan.getBoundingClientRect();

        let newX = clientX - floorRect.left - offset.x;
        let newY = clientY - floorRect.top - offset.y;

        // Boundaries
        const maxX = floorRect.width - character.offsetWidth;
        const maxY = floorRect.height - character.offsetHeight;

        newX = Math.max(0, Math.min(newX, maxX));
        newY = Math.max(0, Math.min(newY, maxY));

        character.style.left = newX + 'px';
        character.style.top = newY + 'px';

        state.characterPos = { x: Math.round(newX), y: Math.round(newY) };
        state.lastMovementTime = Date.now(); // Update last movement time
    }

    // Update the window.setAppState function to reset cursor when changing from lying state
    window.setAppState = function (newState) {
        // If changing from lying state, reset cursor
        if (state.appState === 'lying' && newState !== 'lying') {
            character.style.cursor = 'grab';
        }

        // If changing to lying state, set cursor to not-allowed
        if (newState === 'lying') {
            character.style.cursor = 'not-allowed';
        }

        // Rest of the existing function remains the same
        if (state.appState === 'lying' && newState !== 'lying') {
            state.fallDetectorActive = false;
            state.fallDetected = false;
            updateDetectionStatus();
        }

        state.appState = newState;
        character.className = ''; // reset

        if (state.fallDetected && newState === 'lying') {
            character.classList.add('state-fall-detected');
        } else {
            character.classList.add(`state-${newState}`);
        }

        // Update Buttons
        document.querySelectorAll('.btn-group button').forEach(btn => btn.classList.remove('active'));
        document.getElementById(`btn-${newState}`).classList.add('active');

        // Update Status Badge
        statusBadge.className = 'status-badge';
        if (state.fallDetected) {
            statusBadge.textContent = "⚠️ FALL DETECTED";
            statusBadge.classList.add('status-alert');
        } else if (newState === 'lying') {
            statusBadge.textContent = "Person Lying Down";
            statusBadge.classList.add('status-warn');
        } else if (newState === 'sit') {
            statusBadge.textContent = "Person Sitting";
            statusBadge.classList.add('status-warn');
        } else {
            statusBadge.textContent = "System Normal";
            statusBadge.classList.add('status-ok');
        }
        updateUI();
    };
    function drag(e) {
        if (!state.isDragging) return;
        e.preventDefault();

        const clientX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
        const clientY = e.type.includes('touch') ? e.touches[0].clientY : e.clientY;

        const floorRect = floorPlan.getBoundingClientRect();

        let newX = clientX - floorRect.left - offset.x;
        let newY = clientY - floorRect.top - offset.y;

        // Boundaries
        const maxX = floorRect.width - character.offsetWidth;
        const maxY = floorRect.height - character.offsetHeight;

        newX = Math.max(0, Math.min(newX, maxX));
        newY = Math.max(0, Math.min(newY, maxY));

        character.style.left = newX + 'px';
        character.style.top = newY + 'px';

        state.characterPos = { x: Math.round(newX), y: Math.round(newY) };
        state.lastMovementTime = Date.now(); // Update last movement time
    }

    function endDrag() {
        if (state.isDragging) {
            state.isDragging = false;
            character.style.cursor = 'grab';
            detectRoom();
            updateUI(); // Immediate visual update
        }
    }

    // Attach Event Listeners
    character.addEventListener('mousedown', startDrag);
    character.addEventListener('touchstart', startDrag, { passive: false });
    document.addEventListener('mousemove', drag);
    document.addEventListener('touchmove', drag, { passive: false });
    document.addEventListener('mouseup', endDrag);
    document.addEventListener('touchend', endDrag);

    // --- 3. Logic Functions ---

    function detectRoom() {
        const charRect = character.getBoundingClientRect();
        const bedRect = bedroom.getBoundingClientRect();
        const livRect = livingRoom.getBoundingClientRect();
        const charCenterX = charRect.left + charRect.width / 2;

        if (charCenterX < bedRect.right) {
            state.currentRoom = 'Bedroom';
        } else if (charCenterX >= livRect.left) {
            state.currentRoom = 'Living Room';
        } else {
            state.currentRoom = 'Corridor';
        }
    }

    window.setAppState = function (newState) {
        // If changing from lying state, reset fall detection
        if (state.appState === 'lying' && newState !== 'lying') {
            state.fallDetectorActive = false;
            state.fallDetected = false;
            updateDetectionStatus();
        }

        state.appState = newState;
        character.className = ''; // reset

        if (state.fallDetected && newState === 'lying') {
            character.classList.add('state-fall-detected');
        } else {
            character.classList.add(`state-${newState}`);
        }

        // Update Buttons
        document.querySelectorAll('.btn-group button').forEach(btn => btn.classList.remove('active'));
        document.getElementById(`btn-${newState}`).classList.add('active');

        // Update Status Badge
        statusBadge.className = 'status-badge';
        if (state.fallDetected) {
            statusBadge.textContent = "⚠️ FALL DETECTED";
            statusBadge.classList.add('status-alert');
        } else if (newState === 'lying') {
            statusBadge.textContent = "Person Lying Down";
            statusBadge.classList.add('status-warn');
        } else if (newState === 'sit') {
            statusBadge.textContent = "Person Sitting";
            statusBadge.classList.add('status-warn');
        } else {
            statusBadge.textContent = "System Normal";
            statusBadge.classList.add('status-ok');
        }
        updateUI();
    };

    window.triggerFallDetection = function () {
        if (state.appState !== 'lying') {
            alert("Fall detection only works when person is in lying position");
            return;
        }

        state.fallDetectorActive = true;
        fallDetectionBtn.disabled = true;
        fallDetectionBtn.textContent = "Detecting...";

        // Show visual feedback
        detectionIndicator.textContent = "Monitoring for movement...";
        detectionIndicator.className = "status-warn";

        // Set timeout for fall detection
        setTimeout(() => {
            fallDetectionBtn.disabled = false;
            fallDetectionBtn.textContent = "Trigger Fall Detector";

            // Only count as fall if still in lying position and no movement
            if (state.fallDetectorActive && state.appState === 'lying' &&
                (Date.now() - state.lastMovementTime) > FALL_DETECTION_DURATION) {
                state.fallDetected = true;
                updateDetectionStatus();
            } else {
                state.fallDetectorActive = false;
                updateDetectionStatus();
            }
        }, FALL_DETECTION_DURATION);

        // Update UI immediately
        updateUI();
    };

    function updateDetectionStatus() {
        if (state.fallDetected) {
            detectionIndicator.textContent = "FALL DETECTED!";
            detectionIndicator.className = "status-active";
            character.classList.add('state-fall-detected');

            // Update status badge
            statusBadge.textContent = "⚠️ FALL DETECTED";
            statusBadge.className = "status-badge status-alert";
        } else if (state.fallDetectorActive) {
            detectionIndicator.textContent = "Monitoring...";
            detectionIndicator.className = "status-warn";
        } else {
            detectionIndicator.textContent = "No Fall Detected";
            detectionIndicator.className = "status-inactive";
            character.classList.remove('state-fall-detected');
        }
    }

    function generateSignalData() {
        const signalId = 'SIG-' + Math.random().toString(36).substr(2, 9).toUpperCase();
        const timestamp = new Date().toISOString();
        const confidence = (0.85 + Math.random() * 0.14).toFixed(4);
        const timeSinceLastMovement = Date.now() - state.lastMovementTime;

        return {
            id: signalId,
            timestamp: timestamp,
            room: state.currentRoom,
            x: state.characterPos.x,
            y: state.characterPos.y,
            state: state.appState,
            fallDetected: state.fallDetected,
            fallDetectorActive: state.fallDetectorActive,
            timeSinceLastMovement: timeSinceLastMovement,
            confidence: confidence
        };
    }

    function updateUI() {
        const payload = generateSignalData();

        // 1. Update Image (Simulated)
        const seed = `${state.currentRoom}-${state.appState}-${state.fallDetected}`;
        imagePreview.src = `https://picsum.photos/seed/${seed}/300/150.jpg?blur=2`;

        // 2. Update Log
        const logMsg = `[${payload.timestamp.split('T')[1].split('.')[0]}] Room: ${payload.room} | State: ${payload.state.toUpperCase()} | Fall Detected: ${payload.fallDetected}\n`;
        signalOutput.innerText = logMsg + JSON.stringify(payload, null, 2);

        if (payload.prediction) {
            const predictionEl = document.createElement('div');
            predictionEl.innerHTML = `<strong>AI Prediction:</strong> ${payload.prediction.prediction} (${(payload.prediction.confidence * 100).toFixed(1)}%)`;
            predictionEl.style.color = payload.prediction.prediction === 'fall' ? 'red' : 'green';
            predictionEl.style.marginTop = '10px';
            predictionEl.style.padding = '5px';
            predictionEl.style.borderRadius = '4px';
            predictionEl.style.backgroundColor = '#f8f9fa';
            
            // Replace or append prediction element
            const existingPrediction = document.querySelector('.model-prediction');
            if (existingPrediction) {
                existingPrediction.replaceWith(predictionEl);
            } else {
                signalOutput.parentNode.insertBefore(predictionEl, signalOutput);
            }
            predictionEl.className = 'model-prediction';
        }
        
        // 3. Update detection status
        updateDetectionStatus();
    }

    // --- 4. Backend Communication (The "Service") ---

    function sendLogToBackend() {
        // Blink indicator green to show sending
        blinkIndicator.classList.add('blink-green');

        const data = generateSignalData();

        console.log("Sending data to Node.js backend...", data);

        fetch('/api/log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(data)
        })
            .then(response => response.json())
            .then(result => {
                console.log("Backend response:", result);
            })
            .catch(error => {
                console.error("Error sending to backend:", error);
                blinkIndicator.classList.add('blink-red');
            })
            .finally(() => {
                // Remove blink class after a short delay
                setTimeout(() => {
                    blinkIndicator.classList.remove('blink-green', 'blink-red');
                }, 300);
            });
    }

    // --- 5. Timers ---

    // Update UI immediately on load
    detectRoom();
    updateUI();

    // Send signal to backend every 1 second
    setInterval(sendLogToBackend, LOGGING_INTERVAL_MS);

    // ADD THIS NEW INTERVAL TO UPDATE UI EVERY SECOND
    setInterval(updateUI, 1000);

    // Periodic check for fall detection state
    setInterval(() => {
        // If person moves while fall detected, reset fall detection
        if (state.fallDetected && (Date.now() - state.lastMovementTime) < 1000) {
            state.fallDetected = false;
            updateDetectionStatus();
            // UI will be updated by the interval above
        }
    }, 500);
});