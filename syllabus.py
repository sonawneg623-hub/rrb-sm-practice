"""Subjects and topics from the CBT syllabus in CEN 08/2026 (para 15.1).

SYLLABUS maps subject -> topic -> keywords used for the offline topic guesser.
Questions whose topic can't be guessed are stored with topic = None ("Untagged").
"""
import re

# The 20 marks of "Logical Capability" are split here into Logical Reasoning and Reading Comprehension.
PATTERN = {  # questions per subject in the 100-question RRB pattern
    "Basic Science & Maths": 30,
    "Data Analysis & Interpretation": 30,
    "Logical Reasoning": 10,
    "Reading Comprehension": 10,
    "Mental Reasoning": 20,
}

SYLLABUS = {
    "Basic Science & Maths": {
        "Number System": ["number system", "divisible", "divisibility", "remainder", "prime", "composite", "unit digit", "factorial", "square root", "cube root", "index", "indices", "power of", "surd", "^"],
        "Ratio & Proportion": ["ratio", "proportion", "proportional", "mixture", "partnership"],
        "Averages": ["average", "mean of", "arithmetic mean"],
        "Percentages": ["percent", "%", "increase by", "decrease by"],
        "Profit, Loss & Discount": ["profit", "loss", "discount", "cost price", "selling price", "marked price", "c.p", "s.p"],
        "Time, Speed & Distance": ["speed", "km/h", "kmph", "train", "distance", "stream", "boat", "relative speed", "journey", "overtake"],
        "Time & Work": ["work", "pipe", "cistern", "tank", "days to complete", "men can", "efficiency", "wages"],
        "Algebra": ["algebra", "polynomial", "factorise", "factorize", "expression", "identity", "(a+b)", "quadratic", "roots of"],
        "Linear Equations": ["linear equation", "simultaneous", "pair of equations", "solve for x", "x + y"],
        "Arithmetic Progression": ["arithmetic progression", "a.p", "common difference", "nth term", "sum of the first", "series"],
        "LCM & HCF": ["lcm", "hcf", "gcd", "l.c.m", "h.c.f", "least common", "highest common"],
        "Geometry & Trigonometry": ["triangle", "circle", "angle", "parallel", "tangent", "chord", "sin", "cos", "tan", "trigonometr", "polygon", "congruent", "similar"],
        "Mensuration (Area & Volume)": ["area", "volume", "perimeter", "cylinder", "cone", "sphere", "cube", "cuboid", "rectangle", "surface area", "circumference"],
        "Probability & Statistics": ["probability", "dice", "coin", "median", "mode", "standard deviation", "variance", "statistics"],
        "Units & Measurements": ["unit of", "si unit", "units", "measurement", "measure", "dimension", "vernier", "screw gauge", "least count", "metre", "meter", "kilogram", "convert", "conversion", "cgs", "mks", "scalar", "vector", "physical quantity", "significant figure"],
        "Mass, Weight & Density": ["density", "mass", "weight", "buoyan", "archimedes", "specific gravity", "kg/m", "g/cm", "newton", "gravity", "float", "sink"],
        "Work, Power & Energy": ["power developed", "work done", "joule", "watt", "horsepower", "energy", "potential energy", "lifts", "power of an engine", "power of a motor", "kwh", "kilowatt"],
        "Kinetic Energy": ["kinetic energy", "momentum", "collision"],
        "Friction": ["friction", "coefficient of friction", "rough surface", "inclined plane"],
        "Speed, Velocity & Relative Velocity": ["velocity", "acceleration", "relative velocity", "displacement", "projectile", "free fall", "m/s"],
        "Heat & Temperature": ["heat", "temperature", "celsius", "kelvin", "calorie", "specific heat", "thermal", "expansion"],
        "Basic Electricity": ["current", "voltage", "resistance", "ohm", "circuit", "ampere", "volt", "battery", "resistor", "electric"],
        "Levers & Simple Machines": ["lever", "pulley", "fulcrum", "mechanical advantage", "inclined plane", "wedge", "screw", "gear"],
    },
    "Data Analysis & Interpretation": {
        "Tables": ["table", "tabular"],
        "Bar Graphs": ["bar graph", "bar chart", "histogram"],
        "Line Graphs": ["line graph", "line chart", "trend"],
        "Pie Charts": ["pie chart", "pie-chart", "pie diagram", "central angle"],
        "Scatter Plots": ["scatter"],
        "Statistical Distributions": ["distribution", "frequency", "ogive", "normal curve", "skew", "curve"],
        "Venn Diagrams": ["venn", "overlap", "only in", "both and"],
        "Data Sufficiency": ["sufficient", "statement i", "statement 1", "data sufficiency", "alone is sufficient"],
        "Data Arrangement": ["arrange", "data arrangement", "rank", "caselet"],
        "Mixed Data Interpretation": ["data given", "following data", "given data", "passage data"],
    },
    "Logical Reasoning": {
        "Binary Logic": ["binary", "true or false", "truth", "and gate", "or gate", "boolean", "logic gate"],
        "Syllogism": ["syllogism", "conclusions", "all a are", "some a are", "no a is", "statements:", "conclusion i"],
        "Clocks & Calendars": ["clock", "calendar", "hour hand", "minute hand", "leap year", "day of the week", "o'clock", "weekday"],
        "Assumptions": ["assumption", "assumes", "inference", "argument", "strengthen", "weaken"],
        "Blood Relations": ["blood relation", "sister of", "brother of", "father of", "mother of", "uncle", "aunt", "nephew", "niece", "son of", "daughter of"],
        "Family Tree": ["family tree", "generation", "married couple", "grandfather", "grandmother", "grandson"],
        "Logic Puzzles": ["puzzle", "who is", "seated", "floor", "box", "schedule", "each of", "five friends", "six persons"],
    },
    "Reading Comprehension": {
        "Main Idea": ["main idea", "central idea", "central theme", "best title", "primary purpose", "passage mainly"],
        "Supporting Idea": ["supporting", "according to the passage", "the author mentions", "which of the following is true", "stated in the passage"],
        "Application": ["application", "apply", "analogous", "most likely", "would agree", "implies", "can be inferred"],
        "Logical Structure & Style": ["tone", "style", "structure", "the author's attitude", "purpose of the second paragraph", "organization of the passage"],
    },
    "Mental Reasoning": {
        "Analogy": ["analogy", "is related to", "as ... is to", ":: ", "same way as", "in the same relationship"],
        "Series Completion": ["series", "next term", "missing term", "complete the series", "what comes next", "wrong number"],
        "Coding-Decoding": ["coded", "code language", "coding", "decoded", "is written as", "is coded as"],
        "Ranking": ["rank", "ranking", "position from", "from the top", "from the bottom", "tallest", "shortest", "heavier"],
        "Arrangements": ["arrangement", "arranged in a row", "sitting in a circle", "circular", "facing north", "seating", "sit in a row", "in a line"],
    },
}


def topics_for(subject: str):
    return list(SYLLABUS.get(subject, {}))


def guess_topic(subject: str, text: str):
    """Cheap offline guess: the topic with most keyword hits (None if nothing matches)."""
    topics = SYLLABUS.get(subject)
    if not topics:
        return None
    low = " " + re.sub(r"\s+", " ", text.lower()) + " "
    best, best_score = None, 0
    for topic, words in topics.items():
        score = 0
        for w in words:
            if w in low:
                score += 2 if len(w) > 6 else 1
        if score > best_score:
            best, best_score = topic, score
    return best


_STOP = {"and", "the", "of", "a", "in", "to", "for", "mock", "test", "set", "part", "practice", "paper", "rrb", "station", "master", "pdf"}


def _stem(w: str) -> str:
    return w[:-1] if len(w) > 3 and w.endswith("s") else w


def _tokens(text: str):
    text = text.lower().replace("&", " and ")
    return [_stem(t) for t in re.findall(r"[a-z0-9]+", text)]


def topic_from_title(subject: str, title: str):
    """If the PDF's title / file name names a topic ("Units_and_Measurements_Mock_Test_02"),
    return that topic. Needs every significant word of the topic name; the longest topic wins."""
    topics = SYLLABUS.get(subject) or {}
    have = set(_tokens(title))
    best, best_n = None, 0
    for topic in topics:
        need = [t for t in _tokens(topic) if t not in _STOP]
        if need and all(t in have for t in need) and len(need) > best_n:
            best, best_n = topic, len(need)
    return best
