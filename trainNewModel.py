import tensorflow as tf
from tensorflow.keras import layers, models
from tensorflow.keras.applications import MobileNetV2
from datetime import datetime
import matplotlib.pyplot as plt
import os
import numpy as np

# ======================
# 1. CONFIGURATION
# ======================
# Path to your main folder containing 'lay', 'nonlay', 'sit' subfolders
DATASET_DIR = 'dataset' 

# MobileNetV2 standard input size
IMG_HEIGHT = 224
IMG_WIDTH = 224
BATCH_SIZE = 32
EPOCHS = 20  # Start with 20; MobileNet learns fast
LEARNING_RATE = 0.0001

# Generate a timestamp string (e.g., "20231027_153045")
timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")

# Output filenames with timestamp
# Note: We remove the extension here so we can add the timestamp before it
MODEL_NAME = f'mobilenet_heatmap_classifier_{timestamp}'
TFLITE_NAME = f'mobilenet_heatmap_classifier_pi_{timestamp}.tflite'
PLOT_NAME = f'training_history_{timestamp}.png'
LABELS_NAME = f'class_names_{timestamp}.txt'

# ======================
# 2. DATA LOADING
# ======================
print(f"Loading data from: {DATASET_DIR}")

# We use the built-in utility which handles:
# 1. Reading subfolders as class names
# 2. Assigning integer labels
# 3. Splitting Train/Validation
train_ds = tf.keras.utils.image_dataset_from_directory(
    DATASET_DIR,
    validation_split=0.2,
    subset="training",
    seed=123,
    image_size=(IMG_HEIGHT, IMG_WIDTH),
    batch_size=BATCH_SIZE
)

val_ds = tf.keras.utils.image_dataset_from_directory(
    DATASET_DIR,
    validation_split=0.2,
    subset="validation",
    seed=123,
    image_size=(IMG_HEIGHT, IMG_WIDTH),
    batch_size=BATCH_SIZE
)

# Get class names (e.g., ['lay', 'nonlay', 'sit'])
class_names = train_ds.class_names
num_classes = len(class_names)
print(f"Classes found: {class_names}")

# Optimize data loading performance
AUTOTUNE = tf.data.AUTOTUNE
train_ds = train_ds.cache().shuffle(1000).prefetch(buffer_size=AUTOTUNE)
val_ds = val_ds.cache().prefetch(buffer_size=AUTOTUNE)

# ======================
# 3. MODEL BUILDING (TRANSFER LEARNING)
# ======================
print("Building MobileNetV2 Transfer Learning model...")

# 1. Load the pre-trained MobileNetV2 base (without the top classification head)
# We use 'imagenet' weights. input_shape matches our data.
base_model = MobileNetV2(
    input_shape=(IMG_HEIGHT, IMG_WIDTH, 3),
    include_top=False,       # Remove the final classification layer
    weights='imagenet'       # Use pre-learned features
)

# 2. Freeze the base model
# We don't want to destroy the pre-learned edge/shape detectors yet
base_model.trainable = False

# 3. Create the new top layers for your specific 3 classes
inputs = tf.keras.Input(shape=(IMG_HEIGHT, IMG_WIDTH, 3))

# MobileNetV2 expects inputs in [-1, 1]. We rescale [0, 255] -> [-1, 1] here.
# Note: If using standard MobileNet preprocessing, the range is specific.
# However, for custom data, simple normalization often works well with transfer learning.
x = layers.Rescaling(1./127.5, offset=-1.0)(inputs) 

# Pass through the frozen base model
x = base_model(x, training=False)

# Add custom classification head
x = layers.GlobalAveragePooling2D()(x) # Pool the features
x = layers.Dropout(0.2)(x)             # Reduce overfitting
outputs = layers.Dense(num_classes, activation='softmax')(x)

model = models.Model(inputs, outputs)

model.compile(
    optimizer=tf.keras.optimizers.Adam(learning_rate=LEARNING_RATE),
    loss=tf.keras.losses.SparseCategoricalCrossentropy(from_logits=False),
    metrics=['accuracy']
)

model.summary()

# ======================
# 4. TRAINING
# ======================
print("Starting training...")

# Callbacks to stop training if we stop improving
callbacks = [
    tf.keras.callbacks.EarlyStopping(
        monitor='val_accuracy', 
        patience=5, 
        restore_best_weights=True
    ),
    tf.keras.callbacks.ReduceLROnPlateau(
        monitor='val_loss', 
        factor=0.2, 
        patience=3, 
        min_lr=1e-5
    )
]

history = model.fit(
    train_ds,
    validation_data=val_ds,
    epochs=EPOCHS,
    callbacks=callbacks
)

# ======================
# 5. PLOT TRAINING CURVE
# ======================
def plot_history(hist):
    acc = hist.history['accuracy']
    val_acc = hist.history['val_accuracy']
    loss = hist.history['loss']
    val_loss = hist.history['val_loss']
    
    epochs_range = range(len(acc))

    plt.figure(figsize=(12, 5))
    
    # Plot Accuracy
    plt.subplot(1, 2, 1)
    plt.plot(epochs_range, acc, label='Training Accuracy')
    plt.plot(epochs_range, val_acc, label='Validation Accuracy')
    plt.legend(loc='lower right')
    plt.title('Training and Validation Accuracy')

    # Plot Loss
    plt.subplot(1, 2, 2)
    plt.plot(epochs_range, loss, label='Training Loss')
    plt.plot(epochs_range, val_loss, label='Validation Loss')
    plt.legend(loc='upper right')
    plt.title('Training and Validation Loss')
    
    plt.savefig(PLOT_NAME)
    print(f"Training curve saved to {PLOT_NAME}")
    # plt.show() # Uncomment if you want to see the window pop up

plot_history(history)

# ======================
# 6. SAVE MODELS
# ======================
print("\nSaving models...")

# 1. Save the Keras model (for future PC use or retraining)
keras_path = f"{MODEL_NAME}.keras"
model.save(keras_path)
print(f"Keras model saved: {keras_path}")

# 2. Convert to TFLite (for Raspberry Pi)
print("Converting to TFLite...")
converter = tf.lite.TFLiteConverter.from_keras_model(model)

# Optimize for size/speed on Raspberry Pi (recommended)
converter.optimizations = [tf.lite.Optimize.DEFAULT]

tflite_model = converter.convert()

with open(TFLITE_NAME, 'wb') as f:
    f.write(tflite_model)
print(f"TFLite model saved: {TFLITE_NAME}")

# 3. Save class names (So the Pi knows 0=lay, 1=nonlay, etc.)
with open(LABELS_NAME, 'w') as f:
    for name in class_names:
        f.write(f"{name}\n")
print(f"Class labels saved: {LABELS_NAME}")

print("\nAll done!")