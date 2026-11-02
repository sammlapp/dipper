import base64
import os
from google import genai
from IPython.display import Image, display
import datetime
import pandas as pd

client = genai.Client(
    api_key=os.environ.get("GEMINI_API_KEY"),
)

generation_config = {
    "temperature": 1,
    "max_output_tokens": 65536,
    "top_p": 0.95,
    "thinking_level": "minimal",
    "image_config": {
        "image_size": "1K",
    },
}

species_csv = pd.read_csv("./bbs_species.csv")
species_list = species_csv["English_Common_Name"].tolist()

# 10 at a time
for i in range(0, len(species_list), 10):
    sp_list = species_list[i : i + 10]

    interaction = client.interactions.create(
        model="models/gemini-3.1-flash-lite-image",
        input=f"""draw a panel with \"headshot\" illustrations of these bird species, with accurate anatomy, plumage, and field marks. Lay them out in a grid on a white background with whitespace separating each one. Keep the style, background, and layout of the grid consistent across panels and matching the first set of panels you created. Species:{' '.join(sp_list)}""",
        generation_config=generation_config,
        response_modalities=["image", "text"],
    )
    dt = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    for step in interaction.steps:
        if step.type == "model_output" and step.content:
            for part in step.content:
                if part.type == "text":
                    print(part.text)
                elif part.type == "image":
                    # display(Image(data=base64.b64decode(part.data)))
                    # save the image to a file
                    with open(f"bird_species_panel_{i}_{dt}.png", "wb") as f:
                        f.write(base64.b64decode(part.data))

    break
